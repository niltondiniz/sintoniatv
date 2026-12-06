"""Testa a UI com a API YouTube substituída. Não comprova reprodução no YouTube/TV."""
import functools
import http.server
from pathlib import Path
import threading
import json
import re
import tempfile
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit, parse_qs, unquote
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path == '/api/channels':
            channels = [
                {'id':'blender','number':'101','name':'Seleção Blender','category':'Animação','mark':'B','color':'#3464f4','description':'Histórias feitas para a tela grande.'},
                {'id':'bunny','number':'102','name':'Big Buck Bunny','category':'Animação','mark':'BB','color':'#21856e','description':'Um pequeno encontro. Uma grande aventura.'},
                {'id':'sintel','number':'103','name':'Sintel','category':'Curtas','mark':'S','color':'#a45c3b','description':'Uma jornada pelo universo dos filmes abertos.'}
            ]
            return self.respond({'channels':channels})
        if parsed.path.startswith('/api/channels/') and parsed.path.endswith('/schedule'):
            channel_id = unquote(parsed.path.split('/')[3])
            date = parse_qs(parsed.query).get('date', [''])[0]
            start = datetime.fromisoformat(date).replace(tzinfo=timezone.utc) + timedelta(hours=3)
            end = start + timedelta(days=1)
            catalog = [('aqz-KE-bpKQ','Big Buck Bunny','Blender Foundation',596),('eRsGyueVLvQ','Sintel','Blender Foundation',888)]
            items, cursor, position = [], 0, 0
            while cursor < 86400:
                video_id, title, author, duration = catalog[(position + (1 if channel_id == 'sintel' else 0)) % len(catalog)]
                item_end = min(86400, cursor + duration)
                items.append({'position':position,'videoId':video_id,'title':title,'author':author,'description':'Descrição do vídeo de teste.','sourceDurationSeconds':duration,'startSecond':cursor,'endSecond':item_end,'isRepeat':position > 1})
                cursor = item_end
                position += 1
            return self.respond({'channelId':channel_id,'requestedDate':date,'sourceDate':date,'timeZone':'America/Sao_Paulo','dayStart':start.isoformat(),'dayEnd':end.isoformat(),'serverNow':datetime.now(timezone.utc).isoformat(),'isFallback':False,'offAir':False,'isDemo':False,'items':items})
        super().do_GET()

    def respond(self, body):
        payload = json.dumps(body).encode()
        self.send_response(200); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(payload))); self.end_headers(); self.wfile.write(payload)

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(ROOT / 'app')))
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{server.server_port}/'
mock = """
window.__loads = 0;
window.__players = [];
window.__playAttempts = [];
window.YT = {
  PlayerState: {PLAYING:1,PAUSED:2,BUFFERING:3,ENDED:0},
  Player: function(target, config) {
    var self=this; window.__loads++;
    window.__players.push(this); this.volume=100; this.muted=false;
    var frame=document.createElement('iframe');
    frame.srcdoc='<html style="height:100%;background:#122035;color:white"><body style="height:100%;margin:0;display:flex;align-items:center;justify-content:center;font:20px Arial">Player simulado para teste de navegação</body></html>';
    target.replaceWith(frame); this.frame=frame; this.position=config.playerVars.start;
    this.getIframe=function(){return frame;};
    this.setVolume=function(value){self.volume=value;};
    this.getVolume=function(){return self.volume;};
    this.mute=function(){self.muted=true;};
    this.unMute=function(){self.muted=false;};
    this.isMuted=function(){return self.muted;};
    this.variables=config.playerVars;
    this.playVideo=function(){
      window.__playAttempts.push({volume:self.volume,muted:self.muted});
      if(window.__denyAutoplay && !window.__manualStart){config.events.onAutoplayBlocked();return;}
      if(window.__stallAutoplay && !window.__manualStart)return;
      config.events.onStateChange({data:1});
    };
    this.pauseVideo=function(){config.events.onStateChange({data:2});};
    this.getCurrentTime=function(){return self.position;};
    this.getDuration=function(){return 596;};
    this.seekTo=function(n){self.position=n;};
    this.destroy=function(){frame.remove();};
    setTimeout(function(){config.events.onReady();},0);
  }
};
window.onYouTubeIframeAPIReady();
"""

def setup(page, short_idle=True):
    page.route('https://www.youtube.com/iframe_api', lambda route: route.fulfill(body=mock, content_type='application/javascript'))
    if short_idle:
        page.route('**/config.js', lambda route: route.fulfill(body=(ROOT / 'app/config.js').read_text().replace('idleMs: 20000', 'idleMs: 800'), content_type='application/javascript'))
    page.goto(url)
    expect(page.locator('#media-host iframe')).to_have_count(1)
    expect(page.locator('#player-message')).to_be_hidden()

def assert_panel_fits(page):
    metrics = page.locator('.now-panel').evaluate('''(panel) => {
      const r=panel.getBoundingClientRect();
      const nodes=[...panel.querySelectorAll(':scope > *, #channel-name, #episode-title, #episode-author, button, input')];
      return {height:panel.clientHeight, scrollHeight:panel.scrollHeight, width:panel.clientWidth, scrollWidth:panel.scrollWidth,
        scrollTop:panel.scrollTop, bounds:{top:r.top,bottom:r.bottom,left:r.left,right:r.right},
        children:nodes.filter(n => n.getClientRects().length).map(n => {const b=n.getBoundingClientRect();return {id:n.id||n.className,top:b.top,bottom:b.bottom,left:b.left,right:b.right}})};
    }''')
    assert metrics['scrollHeight'] <= metrics['height']+1, metrics
    assert metrics['scrollWidth'] <= metrics['width']+1, metrics
    assert metrics['scrollTop'] == 0, metrics
    for child in metrics['children']:
        assert child['top'] >= metrics['bounds']['top']-1 and child['bottom'] <= metrics['bounds']['bottom']+1, child
        assert child['left'] >= metrics['bounds']['left']-1 and child['right'] <= metrics['bounds']['right']+1, child

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=__import__('os').environ.get('CHROMIUM_PATH', '/usr/bin/chromium'), args=['--no-sandbox'])
        page = browser.new_page(viewport={'width':1920, 'height':1080})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        setup(page)
        expect(page.locator('body')).not_to_have_class('watch-mode')
        page.locator('#fullscreen-button').click()
        expect(page.locator('body')).to_have_class('watch-mode')
        bounds = page.locator('#video-stage').bounding_box()
        assert bounds == {'x':0, 'y':0, 'width':1920, 'height':1080}, bounds
        assert page.evaluate('window.__loads') == 1
        page.keyboard.press('Escape')
        expect(page.locator('body')).not_to_have_class('watch-mode')
        expect(page.locator('#fullscreen-button')).to_be_focused()
        assert page.evaluate('window.__loads') == 1, 'Alterar modo recriou o player'
        print('PASS: botão, Voltar, foco e mesmo player nos dois modos')

        page.wait_for_timeout(900)
        expect(page.locator('body')).to_have_class('watch-mode')
        page.keyboard.press('Enter')
        expect(page.locator('body')).not_to_have_class('watch-mode')
        page.wait_for_timeout(450)
        page.keyboard.press('ArrowLeft')
        page.wait_for_timeout(450)
        expect(page.locator('body')).not_to_have_class('watch-mode')
        page.wait_for_timeout(450)
        expect(page.locator('body')).to_have_class('watch-mode')
        page.keyboard.press('ArrowDown')
        expect(page.locator('body')).not_to_have_class('watch-mode')
        print('PASS: inatividade, reinício por interação, OK e setas')

        page.locator('#play-button').click()
        page.wait_for_timeout(900)
        expect(page.locator('body')).not_to_have_class('watch-mode')
        page.locator('#play-button').click()
        page.locator('#settings-button').click()
        page.wait_for_timeout(900)
        expect(page.locator('body')).not_to_have_class('watch-mode')
        expect(page.locator('#settings')).to_be_visible()
        page.locator('#idle-select').select_option('0')
        page.locator('#close-settings').click()
        page.wait_for_timeout(900)
        expect(page.locator('body')).not_to_have_class('watch-mode')
        print('PASS: pausa, diálogo e opção de desativar inatividade')

        page.keyboard.press('f')
        expect(page.locator('body')).to_have_class('watch-mode')
        page.keyboard.press('PageUp')
        expect(page.locator('body')).to_have_class('watch-mode')
        page.keyboard.press('Escape')
        expect(page.locator('#channel-number')).to_have_text('Canal 102')
        page.keyboard.press('Escape')
        expect(page.locator('#exit-dialog')).to_be_visible()
        expect(page.locator('#cancel-exit')).to_be_focused()
        page.keyboard.press('Escape')
        expect(page.locator('#exit-dialog')).to_be_hidden()
        print('PASS: atalho, troca em só vídeo e saída protegida')

        page.reload()
        expect(page.locator('#channel-number')).to_have_text('Canal 102')
        expect(page.locator('#idle-select')).to_have_value('0')
        page.locator('#category-button').focus(); page.keyboard.press('Enter')
        page.keyboard.press('ArrowDown'); page.keyboard.press('ArrowDown'); page.keyboard.press('Escape')
        expect(page.locator('#category-button')).to_be_focused()
        expect(page.locator('#category-button')).to_contain_text('Todas as categorias')
        page.keyboard.press('Enter'); page.keyboard.press('ArrowDown'); page.keyboard.press('ArrowDown'); page.keyboard.press('Enter')
        expect(page.locator('#category-button')).to_contain_text('Curtas')
        expect(page.locator('.channel-row')).to_have_count(1)
        page.locator('#category-button').click(); page.locator('#category-0').click()
        for width, height in [(1280,720), (1920,1080)]:
            page.set_viewport_size({'width':width,'height':height})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight')
            for node in ['#fullscreen-button','#guide-now','#channel-sintel']:
                r = page.locator(node).bounding_box()
                assert r and 0 <= r['y'] and r['y']+r['height'] <= height, (node,r)
        assert not errors, errors
        results = ROOT / 'test-results'; results.mkdir(exist_ok=True)
        page.screenshot(path=str(results / 'guide-mocked-player.png'))
        page.route('**/api/channels', lambda route: route.fulfill(json={'channels': [
            {'id':str(number),'number':str(number),'name':name,'category':category,'mark':mark,'color':color}
            for number,name,category,mark,color in [
                (101,'Cinema','Filmes','CI','#364c7a'),
                (102,'Esportes','Esportes','ES','#2f7544'),
                (103,'English B1','Educação','EN','#405886'),
                (104,'Tecnologia','Tecnologia','TE','#3d7a42'),
                (105,'Comédia','Comédia','CO','#a85821'),
                (106,'Música brasileira','Música','MB','#2459ed')]
        ]}))
        page.evaluate("localStorage.setItem('sintonia.theme','dark'); localStorage.setItem('sintonia.channel','106')")
        page.reload()
        expect(page.locator('#channel-106')).to_have_attribute('aria-current','true')
        expect(page.locator('#channel-info')).to_be_hidden(timeout=6500)
        page.locator('#guide-now').focus()
        for width,height,name in [(1920,1080,'redesign-1920x1080.png'),(1280,720,'redesign-1280x720.png'),(1920,868,'redesign-1920x868.png'),(960,540,'redesign-960x540.png')]:
            page.set_viewport_size({'width':width,'height':height})
            page.wait_for_timeout(120)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight')
            stage = page.locator('#video-stage').bounding_box()
            assert abs(stage['width']/stage['height'] - 16/9) < .01, (width,height,stage)
            assert_panel_fits(page)
            visible_rows = page.locator('#channel-rows').evaluate('''rows => {
                const viewport = rows.getBoundingClientRect();
                return [...rows.children].filter(row => {
                    const rect = row.getBoundingClientRect();
                    return rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1;
                }).map(row => row.querySelector('button').id);
            }''')
            assert len(visible_rows) == (3 if height <= 620 else 4), visible_rows
            assert visible_rows[-1] == 'channel-106', visible_rows
            expect(page.locator('.program small').first).to_have_text(re.compile(r'^\d{2}:\d{2} — \d{2}:\d{2}$'))
            page.screenshot(path=str(results / name))
        page.locator('#next-channel').click()
        expect(page.locator('#channel-101')).to_have_attribute('aria-current','true')
        assert page.locator('#channel-rows').evaluate('rows => rows.scrollTop') == 0
        print('PASS: categorias, horários e canal sintonizado visível em quatro resoluções')
        page.close()

        # A falha de rede deve permitir continuar navegando e impedir o timer.
        failed = browser.new_page(viewport={'width':1920,'height':1080})
        failed.route('https://www.youtube.com/iframe_api', lambda route: route.abort())
        failed.goto(url)
        expect(failed.locator('#player-message-title')).to_have_text('Não foi possível sintonizar')
        expect(failed.locator('#retry-button')).to_be_visible()
        expect(failed.locator('body')).not_to_have_class('watch-mode')
        failed.locator('#settings-button').click()
        expect(failed.locator('#settings')).to_be_visible()
        print('PASS: erro do YouTube mantém acesso à grade e às configurações')

        # Regressão: títulos longos nunca encolhem sobre os blocos abaixo.
        enhanced = browser.new_page(viewport={'width':1920,'height':1080})
        enhanced.on('pageerror', lambda error: errors.append(str(error)))
        enhanced.add_init_script("localStorage.setItem('sintonia.idleMs', '0')")
        long_title = 'Uma aventura pelo universo do cinema, da animação e das histórias extraordinárias que merecem ser vistas na tela grande'
        def schedule_with_long_titles(route):
            response = route.fetch()
            schedule = response.json()
            for item in schedule['items']:
                item['title'] = long_title
            route.fulfill(response=response, json=schedule)
        enhanced.route('**/api/channels/*/schedule?*', schedule_with_long_titles)
        setup(enhanced, short_idle=False)
        expect(enhanced.locator('#episode-title')).to_have_text(long_title)
        enhanced.locator('#settings-button').click()
        enhanced.locator('#theme-select').select_option('dark')
        expect(enhanced.locator('html')).to_have_attribute('data-theme','dark')
        expect(enhanced.locator('#font-select option')).to_have_count(4)
        sizes = []
        for size in ['small','normal','large','extra-large']:
            enhanced.set_viewport_size({'width':1920,'height':1080})
            enhanced.locator('#font-select').select_option(size)
            sizes.append(enhanced.locator('#episode-title').evaluate('(node) => parseFloat(getComputedStyle(node).fontSize)'))
            enhanced.locator('#close-settings').click()
            for width,height in [(1280,720),(1920,1080),(1920,868),(960,540)]:
                enhanced.set_viewport_size({'width':width,'height':height})
                rectangles = enhanced.locator('.now-panel > *').evaluate_all('(nodes) => nodes.map(n => {const r=n.getBoundingClientRect(); return {top:r.top,bottom:r.bottom}})')
                for before,after in zip(rectangles,rectangles[1:]):
                    assert before['bottom'] <= after['top'] + 1, (size,width,before,after)
                assert_panel_fits(enhanced)
                title = enhanced.locator('#episode-title').bounding_box()
                author = enhanced.locator('#episode-author').bounding_box()
                if author:
                    assert title['y']+title['height'] <= author['y']+1
                assert enhanced.evaluate('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight')
            enhanced.locator('#settings-button').click()
        assert sizes == sorted(set(sizes)), sizes
        enhanced.locator('#close-settings').click()
        enhanced.reload()
        expect(enhanced.locator('html')).to_have_attribute('data-theme','dark')
        expect(enhanced.locator('html')).to_have_attribute('data-font','extra-large')
        enhanced.set_viewport_size({'width':1920,'height':1080})
        enhanced.locator('#episode-title').scroll_into_view_if_needed()
        enhanced.screenshot(path=str(results / 'dark-large-mocked-player.png'))
        print('PASS: 4 fontes crescentes, tema persistido e títulos longos sem sobreposição em 540p/720p/1080p')

        def metadata(route):
            route.fulfill(json={ 'title':long_title, 'channelTitle':'Canal original de teste', 'publishedAt':'2008-05-30T00:00:00Z', 'viewCount':'1234567', 'duration':'PT14M48S', 'description':('Descrição completa com quebras de linha.\n' * 80) + '<script>window.injected = true</script>' })
        enhanced.route('**/api/videos/*', metadata)
        enhanced.locator('#details-button').click()
        expect(enhanced.locator('#video-details')).to_be_visible()
        expect(enhanced.locator('#details-channel')).to_have_text('Canal original de teste')
        expect(enhanced.locator('#details-date')).to_contain_text('30 de maio de 2008')
        expect(enhanced.locator('#details-views')).to_have_text('1.234.567')
        expect(enhanced.locator('#details-duration')).to_have_text('14:48')
        expect(enhanced.locator('#details-description')).to_contain_text('<script>')
        assert enhanced.evaluate('window.injected === undefined')
        expect(enhanced.locator('#close-details')).to_be_focused()
        enhanced.keyboard.press('Tab')
        expect(enhanced.locator('#details-description')).to_be_focused()
        enhanced.keyboard.press('ArrowDown')
        assert enhanced.locator('#details-description').evaluate('(n) => n.scrollTop') > 0
        enhanced.wait_for_timeout(900)
        expect(enhanced.locator('body')).not_to_have_class('watch-mode')
        enhanced.keyboard.press('Escape')
        expect(enhanced.locator('#details-button')).to_be_focused()
        enhanced.locator('#details-button').click()
        expect(enhanced.locator('#details-status')).to_have_text('Informações fornecidas pelo YouTube.')
        enhanced.screenshot(path=str(results / 'details-mocked-metadata.png'))
        enhanced.keyboard.press('Escape')
        enhanced.unroute('**/api/videos/*')
        enhanced.route('**/api/videos/*', lambda route: route.fulfill(status=503,json={'error':'METADATA_NOT_CONFIGURED'}))
        enhanced.locator('#details-button').click()
        expect(enhanced.locator('#details-status')).to_contain_text('Não foi possível')
        expect(enhanced.locator('#details-date')).to_have_text('Não disponível')
        expect(enhanced.locator('#details-views')).to_have_text('Não disponíveis')
        enhanced.keyboard.press('Escape')
        enhanced.locator('#play-button').click()
        expect(enhanced.locator('#playback-status-label')).to_have_text('PAUSADO')
        expect(enhanced.locator('#playback-status')).to_have_attribute('aria-label','Voltar ao ponto ao vivo')
        suspended = browser.new_page(viewport={'width':1920,'height':1080})
        setup(suspended)
        suspended.route('**/api/videos/*', metadata)
        suspended.locator('#details-button').click()
        suspended.wait_for_timeout(900)
        expect(suspended.locator('body')).not_to_have_class('watch-mode')
        suspended.keyboard.press('Escape')
        suspended.wait_for_timeout(900)
        expect(suspended.locator('body')).to_have_class('watch-mode')
        assert not errors, errors
        print('PASS: modal com metadados, rolagem pelo controle, suspensão de inatividade, Voltar/foco, falha da API e status pausado')

        audio = browser.new_page(viewport={'width':1920,'height':1080})
        audio.add_init_script("localStorage.setItem('sintonia.idleMs','0')")
        setup(audio, short_idle=False)
        audio.route('**/api/videos/*', metadata)
        expect(audio.locator('#details-button svg')).to_have_count(1)
        assert audio.locator('#details-button').inner_text() == ''
        for control in ['#settings-button','#play-button','#fullscreen-button','#mute-button']:
            expect(audio.locator(control+' svg')).to_have_count(1)
        assert audio.locator('.channel-row').first.bounding_box()['height'] < 65
        audio.locator('#volume-slider').focus()
        audio.keyboard.press('Home')
        expect(audio.locator('#mute-button')).to_have_attribute('aria-pressed','true')
        for _ in range(6): audio.keyboard.press('ArrowRight')
        expect(audio.locator('#volume-slider')).to_have_value('30')
        assert audio.evaluate('window.__players.at(-1).getVolume()') == 30
        audio.locator('#mute-button').click()
        expect(audio.locator('#volume-value')).to_have_text('0%')
        audio.locator('#mute-button').click()
        expect(audio.locator('#volume-value')).to_have_text('30%')
        audio.keyboard.press('m')
        expect(audio.locator('#mute-button')).to_have_attribute('aria-pressed','true')
        audio.keyboard.press('m')
        audio.locator('#next-channel').click()
        expect(audio.locator('#media-host iframe')).to_have_count(1)
        expect(audio.locator('#player-message')).to_be_hidden()
        audio.wait_for_function('window.__players.at(-1).getVolume() === 30')
        assert audio.evaluate('window.__players.at(-1).getVolume()') == 30
        audio.evaluate('window.__players.at(-1).setVolume(55);window.__players.at(-1).mute()')
        expect(audio.locator('#mute-button')).to_have_attribute('aria-pressed','true')
        audio.reload()
        expect(audio.locator('#player-message')).to_be_hidden()
        expect(audio.locator('#mute-button')).to_have_attribute('aria-pressed','false')
        assert audio.evaluate('window.__players.at(-1).getVolume()') == 55
        audio.locator('#fullscreen-button').click()
        loads = audio.evaluate('window.__loads')
        audio.keyboard.press('i')
        expect(audio.locator('#video-details')).to_be_visible()
        audio.keyboard.press('Escape')
        expect(audio.locator('body')).to_have_class('watch-mode')
        audio.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Unidentified',keyCode:457,bubbles:true}))")
        expect(audio.locator('#video-details')).to_be_visible()
        audio.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Info',keyCode:457,bubbles:true}))")
        expect(audio.locator('#video-details')).to_be_hidden()
        expect(audio.locator('body')).to_have_class('watch-mode')
        assert audio.evaluate('window.__loads') == loads
        audio.keyboard.press('Escape')
        audio.locator('#mute-button').click()
        audio.locator('#fullscreen-button').focus()
        audio.screenshot(path=str(results/'compact-controls-mocked-player.png'))
        print('PASS: ícones SVG locais, grade compacta, volume pelo controle, mute/restauração, persistência e Info em só vídeo')

        # Fecha e reabre o processo do navegador usando o mesmo perfil real.
        with tempfile.TemporaryDirectory(prefix='sintonia-browser-') as profile:
            def persistent():
                return p.chromium.launch_persistent_context(profile, executable_path=__import__('os').environ.get('CHROMIUM_PATH', '/usr/bin/chromium'), args=['--no-sandbox'], viewport={'width':1280,'height':720})
            context = persistent(); chosen = context.pages[0]; setup(chosen,short_idle=False)
            chosen.locator('#settings-button').click()
            chosen.locator('#theme-select').select_option('dark')
            chosen.locator('#font-select').select_option('extra-large')
            chosen.locator('#idle-select').select_option('30000')
            settings_metrics = chosen.locator('#settings .dialog').evaluate('(n) => ({h:n.clientHeight,s:n.scrollHeight})')
            assert settings_metrics['s'] <= settings_metrics['h']+1, settings_metrics
            chosen.locator('#close-settings').click()
            chosen.locator('#volume-slider').focus(); chosen.keyboard.press('Home')
            for _ in range(10): chosen.keyboard.press('ArrowRight')
            chosen.locator('#mute-button').click()
            chosen.locator('#category-button').click(); chosen.locator('#category-2').click(); chosen.locator('#channel-sintel').click()
            chosen.locator('#favorite-button').click(); chosen.locator('#favorites-filter').click()
            context.close()
            context = persistent(); restored = context.pages[0]; setup(restored,short_idle=False)
            expect(restored.locator('html')).to_have_attribute('data-theme','dark')
            expect(restored.locator('html')).to_have_attribute('data-font','extra-large')
            expect(restored.locator('#idle-select')).to_have_value('30000')
            expect(restored.locator('#category-button')).to_contain_text('Curtas')
            expect(restored.locator('#category-2')).to_have_attribute('aria-selected','true')
            expect(restored.locator('#channel-number')).to_have_text('Canal 103')
            expect(restored.locator('#favorite-button')).to_have_attribute('aria-pressed','true')
            expect(restored.locator('#favorites-filter')).to_have_attribute('aria-pressed','true')
            expect(restored.locator('.channel-row')).to_have_count(1)
            expect(restored.locator('#mute-button')).to_have_attribute('aria-pressed','false')
            assert restored.evaluate('window.__players.at(-1).getVolume()') == 50
            assert_panel_fits(restored)
            expect(restored.locator('#volume-value')).to_have_text('50%')
            restored.locator('#volume-slider').focus(); restored.keyboard.press('Home')
            context.close()
            context = persistent(); restored = context.pages[0]; setup(restored,short_idle=False)
            expect(restored.locator('#volume-value')).to_have_text('50%')
            restored.screenshot(path=str(results/'panel-no-scroll-mocked-player.png'))
            context.close()
        print('PASS: painel sem rolagem, favoritos e preferências restaurados após encerrar/reabrir o navegador; abertura com som')

        catalog = browser.new_page(viewport={'width':1920,'height':1080})
        catalog.add_init_script("localStorage.setItem('sintonia.idleMs','0')")
        catalog.on('pageerror', lambda error: errors.append(str(error)))
        metadata_calls = []
        def description_metadata(route):
            video_id = route.request.url.rsplit('/',1)[-1]; metadata_calls.append(video_id)
            route.fulfill(json={'videoId':video_id,'description':'Descrição real do vídeo usada na timeline.\nMais detalhes e uma história longa que será cortada no espaço disponível.'})
        catalog.route('**/api/videos/*',description_metadata)
        setup(catalog,short_idle=False)
        expect(catalog.locator('.program-description')).to_have_count(0)
        assert len(metadata_calls) == 0, metadata_calls
        row_height = catalog.locator('.channel-row').first.bounding_box()['height']
        assert row_height < 65
        assert_panel_fits(catalog)
        catalog.locator('#favorite-button').click()
        expect(catalog.locator('#favorite-button')).to_have_attribute('aria-pressed','true')
        expect(catalog.locator('.channel-rows .favorite-button')).to_have_count(0)
        catalog.locator('#channel-sintel').click(); catalog.locator('#favorite-button').click()
        expect(catalog.locator('#favorite-button')).to_have_attribute('aria-pressed','true')
        catalog.locator('#favorites-filter').click()
        expect(catalog.locator('.channel-row')).to_have_count(2)
        catalog.locator('#channel-blender').click(); catalog.locator('#favorite-button').click()
        expect(catalog.locator('.channel-row')).to_have_count(1)
        catalog.locator('#channel-sintel').click(); catalog.locator('#favorite-button').click()
        expect(catalog.locator('.channel-row')).to_have_count(0)
        expect(catalog.locator('#empty-channels')).to_contain_text('Marque a estrela')
        catalog.locator('#favorite-button').click()
        expect(catalog.locator('.channel-row')).to_have_count(1)
        catalog.reload()
        expect(catalog.locator('#favorites-filter')).to_have_attribute('aria-pressed','true')
        expect(catalog.locator('#favorite-button')).to_have_attribute('aria-pressed','true')
        expect(catalog.locator('.channel-row')).to_have_count(1)
        catalog.locator('#favorites-filter').click()
        expect(catalog.locator('.channel-row')).to_have_count(3)
        catalog.screenshot(path=str(results/'timeline-favorites-mocked.png'))
        print('PASS: timeline sem descrições nem consultas de metadados, favoritos/filtro persistentes e foco após remoção')

        # O início é sempre com áudio, mesmo após uma sessão encerrada em mute.
        allowed = browser.new_page(viewport={'width':1280,'height':720})
        allowed.add_init_script("localStorage.setItem('sintonia.idleMs','0');localStorage.setItem('sintonia.volume','0');localStorage.setItem('sintonia.muted','true');localStorage.setItem('sintonia.lastAudibleVolume','35')")
        setup(allowed,short_idle=False)
        expect(allowed.locator('#play-button')).to_have_attribute('aria-label','Pausar reprodução')
        assert allowed.evaluate('window.__playAttempts[0]') == {'volume':35,'muted':False}
        assert allowed.evaluate('window.__players[0].variables.autoplay') == 1
        assert allowed.evaluate('window.__players[0].variables.mute') == 0

        denied = browser.new_page(viewport={'width':1280,'height':720})
        denied.add_init_script("window.__denyAutoplay=true;localStorage.setItem('sintonia.idleMs','0')")
        setup(denied,short_idle=False)
        expect(denied.locator('#play-button')).to_have_attribute('aria-label','Iniciar vídeo com som')
        denied.wait_for_timeout(1900)
        assert denied.evaluate('window.__playAttempts.length') == 1
        assert denied.evaluate('window.__playAttempts.every(x=>x.muted===false)')
        assert_panel_fits(denied)
        denied.evaluate('window.__manualStart=true')
        denied.locator('#play-button').click()
        expect(denied.locator('#play-button')).to_have_attribute('aria-label','Pausar reprodução')
        assert denied.evaluate('window.__players.at(-1).isMuted()') is False

        manual_pause = browser.new_page(viewport={'width':1280,'height':720})
        manual_pause.add_init_script("window.__stallAutoplay=true;localStorage.setItem('sintonia.idleMs','0')")
        setup(manual_pause,short_idle=False)
        manual_pause.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'MediaPause',keyCode:19,bubbles:true}))")
        manual_pause.wait_for_timeout(1900)
        assert manual_pause.evaluate('window.__playAttempts.length') == 1
        expect(manual_pause.locator('#playback-status-label')).to_have_text('PAUSADO')
        assert not errors, errors
        print('PASS: autoplay com som, volume audível recuperado, bloqueio sem fallback mudo e pausa manual respeitada')
        browser.close()
finally:
    server.shutdown()
