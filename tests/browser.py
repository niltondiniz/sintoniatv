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

def color_key(page, code, key, kind):
    page.evaluate("""({code,key,kind}) => {
      const event = new KeyboardEvent(kind, {key, bubbles:true, cancelable:true});
      Object.defineProperty(event, 'keyCode', {value:code});
      Object.defineProperty(event, 'which', {value:code});
      document.dispatchEvent(event);
    }""", {'code':code,'key':key,'kind':kind})

def capture(page, destination, width, height, font='normal', theme='dark'):
    page.set_viewport_size({'width':width,'height':height})
    page.evaluate("""({font,theme}) => {
      const fontInput=document.querySelector('#font-select');
      fontInput.value=font; fontInput.dispatchEvent(new Event('change',{bubbles:true}));
      const themeInput=document.querySelector('#theme-select');
      themeInput.value=theme; themeInput.dispatchEvent(new Event('change',{bubbles:true}));
    }""", {'font':font,'theme':theme})
    page.wait_for_timeout(100)
    metrics=page.evaluate("""() => {
      const video=document.querySelector('#video-stage').getBoundingClientRect();
      const center=document.querySelector('.center-panel').getBoundingClientRect();
      const epg=document.querySelector('.epg').getBoundingClientRect();
      return {viewport:innerHeight,body:document.body.scrollHeight,scrollX:document.documentElement.scrollWidth-innerWidth,
        video:[video.width,video.height,video.top,video.bottom],center:[center.top,center.bottom],epg:[epg.top,epg.bottom]};
    }""")
    assert metrics['scrollX'] <= 1, metrics
    assert abs(metrics['video'][0]/metrics['video'][1]-16/9) < .01, metrics
    if width >= 900:
        assert metrics['body'] <= height+1, metrics
        assert metrics['video'][3] <= metrics['center'][1]+1, metrics
    page.screenshot(path=str(destination / f'{width}x{height}-{font}-{theme}.png'))
    return metrics

try:
    with sync_playwright() as p:
        import os
        chrome = os.environ.get('CHROMIUM_PATH', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
        browser = p.chromium.launch(executable_path=chrome, headless=True, args=['--no-sandbox'])
        out = ROOT / 'test-results' / 'cinema-guide'
        out.mkdir(parents=True, exist_ok=True)

        tv = browser.new_page(viewport={'width':1920,'height':1080})
        tv.add_init_script('window.webOS = {};')
        tv_errors = []
        tv.on('pageerror', lambda error: tv_errors.append(str(error)))
        setup(tv, short_idle=False)
        expect(tv.locator('body')).to_have_class('tv-env')
        expect(tv.locator('.channel-label')).to_have_count(3)
        expect(tv.locator('#epg-list .epg-item')).to_have_count(8)
        expect(tv.locator('.desktop-controls')).to_be_hidden()
        assert tv.locator('#watching-channel').inner_text() == 'Seleção Blender'
        initial_loads = tv.evaluate('window.__loads')
        tv.keyboard.press('ArrowDown')
        expect(tv.locator('#channel-bunny')).to_have_attribute('aria-selected','true')
        expect(tv.locator('#epg-title')).to_have_text('Big Buck Bunny')
        assert tv.evaluate('window.__loads') == initial_loads
        tv.keyboard.press('ArrowRight')
        expect(tv.locator('#channel-bunny')).to_be_focused()
        tv.keyboard.press('ArrowLeft')
        color_key(tv,405,'ColorF2Yellow','keydown'); color_key(tv,405,'ColorF2Yellow','keyup')
        expect(tv.locator('#channel-bunny .favorite-indicator')).to_have_count(1)
        assert tv.evaluate('window.__loads') == initial_loads
        color_key(tv,405,'ColorF2Yellow','keydown')
        tv.wait_for_timeout(850)
        color_key(tv,405,'ColorF2Yellow','keyup')
        expect(tv.locator('#channel-bunny .favorite-indicator')).to_have_count(1)
        assert tv.evaluate("localStorage.getItem('sintonia.captions')") == 'true'
        color_key(tv,404,'ColorF1Green','keydown'); color_key(tv,404,'ColorF1Green','keyup')
        expect(tv.locator('#video-details')).to_be_visible()
        color_key(tv,404,'ColorF1Green','keydown'); color_key(tv,404,'ColorF1Green','keyup')
        expect(tv.locator('#video-details')).to_be_hidden()
        color_key(tv,404,'ColorF1Green','keydown'); tv.wait_for_timeout(850); color_key(tv,404,'ColorF1Green','keyup')
        expect(tv.locator('#settings')).to_be_visible()
        tv.keyboard.press('Escape')
        expect(tv.locator('#channel-bunny')).to_be_focused()
        loads = tv.evaluate('window.__loads')
        tv.keyboard.press('Enter')
        expect(tv.locator('#watching-channel')).to_have_text('Big Buck Bunny')
        assert tv.evaluate('window.__loads') == loads+1
        expect(tv.locator('#playback-status-label')).to_have_text('AO VIVO')
        tv.keyboard.press('Enter')
        expect(tv.locator('#playback-status-label')).to_have_text('PAUSADO')
        tv.keyboard.press('Enter')
        expect(tv.locator('#playback-status-label')).to_have_text('FORA DO AO VIVO')
        loads = tv.evaluate('window.__loads')
        tv.keyboard.press('1'); tv.keyboard.press('0'); tv.keyboard.press('3')
        expect(tv.locator('#channel-sintel')).to_have_attribute('aria-selected','true')
        assert tv.evaluate('window.__loads') == loads
        tv.wait_for_timeout(2100)
        tv.keyboard.press('Enter')
        expect(tv.locator('#watching-channel')).to_have_text('Sintel')
        assert tv.evaluate('window.__loads') == loads+1
        tv.keyboard.press('9'); tv.keyboard.press('9'); tv.keyboard.press('9'); tv.keyboard.press('Enter')
        expect(tv.locator('#shortcut-notice')).to_have_text('Canal não encontrado')
        tv.locator('#media-host iframe').evaluate("frame => frame.dataset.mode='same'")
        color_key(tv,406,'ColorF3Blue','keydown')
        expect(tv.locator('body')).to_have_class('tv-env watch-mode')
        assert tv.locator('#media-host iframe').get_attribute('data-mode') == 'same'
        tv.keyboard.press('ArrowDown')
        expect(tv.locator('body')).to_have_class('tv-env')
        expect(tv.locator('#channel-sintel')).to_have_attribute('aria-selected','true')
        assert tv.locator('#media-host iframe').get_attribute('data-mode') == 'same'
        tv.wait_for_timeout(2600)
        tv.locator('#media-host iframe').evaluate("frame => frame.dataset.preserve='yes'")
        for width,height in [(1920,1080),(1280,720),(1920,868),(1440,900),(1920,700)]:
            fonts = ['small','normal','large','extra-large'] if (width,height) in [(1920,1080),(1280,720),(1920,868)] else ['normal']
            for font in fonts:
                capture(tv,out,width,height,font)
                assert tv.locator('#media-host iframe').get_attribute('data-preserve') == 'yes'
        assert not tv_errors, tv_errors

        desktop = browser.new_page(viewport={'width':1440,'height':900})
        desktop_errors = []
        desktop.on('pageerror', lambda error: desktop_errors.append(str(error)))
        setup(desktop, short_idle=False)
        expect(desktop.locator('.desktop-controls')).to_be_visible()
        loads=desktop.evaluate('window.__loads')
        desktop.locator('#channel-bunny').click()
        expect(desktop.locator('#epg-title')).to_have_text('Big Buck Bunny')
        assert desktop.evaluate('window.__loads') == loads
        desktop.locator('#watch-selected').click()
        expect(desktop.locator('#watching-channel')).to_have_text('Big Buck Bunny')
        assert desktop.evaluate('window.__loads') == loads+1
        loads=desktop.evaluate('window.__loads')
        desktop.locator('#channel-sintel').click()
        first_program = desktop.locator('#epg-list .epg-time').first.inner_text()
        desktop.locator('#epg-next').click()
        assert desktop.locator('#epg-list .epg-time').first.inner_text() != first_program
        desktop.locator('#epg-prev').click()
        assert desktop.locator('#epg-list .epg-time').first.inner_text() == first_program
        desktop.locator('#channel-sintel').focus()
        desktop.keyboard.press('Enter')
        expect(desktop.locator('#watching-channel')).to_have_text('Sintel')
        assert desktop.evaluate('window.__loads') == loads+1
        expect(desktop.locator('#playback-status-label')).to_have_text('AO VIVO')
        desktop.locator('#play-button').click()
        expect(desktop.locator('#playback-status-label')).to_have_text('PAUSADO')
        desktop.locator('#play-button').click()
        desktop.locator('.favorite-control[data-favorite-id="sintel"]').focus()
        desktop.keyboard.press('Enter')
        expect(desktop.locator('#channel-sintel .favorite-indicator')).to_have_count(1)
        loads=desktop.evaluate('window.__loads')
        desktop.locator('#theme-button').click()
        expect(desktop.locator('html')).to_have_attribute('data-theme','light')
        expect(desktop.locator('#theme-button')).to_have_attribute('aria-label','Ativar tema escuro')
        assert desktop.evaluate('window.__loads') == loads
        desktop.locator('#media-host iframe').evaluate("frame => frame.dataset.preserve='yes'")
        for width,height in [(1440,900),(1180,820),(820,1180),(390,844),(360,740)]:
            capture(desktop,out,width,height,'normal','light' if width == 1440 else 'dark')
            assert desktop.locator('#media-host iframe').get_attribute('data-preserve') == 'yes'
        desktop.set_viewport_size({'width':390,'height':844})
        desktop.locator('#tab-epg').click()
        expect(desktop.locator('.epg')).to_be_visible()
        for selector in ['.desktop-controls button','#tab-epg','#tab-channels','#epg-prev','#epg-next','#theme-button','#settings-button']:
            for target in desktop.locator(selector).all():
                box=target.bounding_box()
                assert box['width'] >= 43 and box['height'] >= 43, (selector,box)
        expect(desktop.locator('.sidebar')).to_be_hidden()
        expect(desktop.locator('#epg-title')).to_have_text('Sintel')
        assert desktop.locator('#media-host iframe').get_attribute('data-preserve') == 'yes'
        desktop.screenshot(path=str(out / '390x844-epg-dark.png'))
        desktop.locator('#tab-channels').click()
        expect(desktop.locator('.sidebar')).to_be_visible()
        for selector in ['.channel-label','.favorite-control','#watch-selected','#category-button']:
            for target in desktop.locator(selector).all():
                box=target.bounding_box()
                assert box['width'] >= 43 and box['height'] >= 43, (selector,box)
        desktop.locator('#settings-button').click()
        desktop.locator('#favorites-toggle').check()
        desktop.locator('#close-settings').click()
        expect(desktop.locator('#channel-sintel')).to_have_attribute('aria-selected','true')
        loads=desktop.evaluate('window.__loads')
        desktop.locator('.favorite-control[data-favorite-id="sintel"]').click()
        expect(desktop.locator('#channel-rows .channel-label')).to_have_count(0)
        assert desktop.evaluate('window.__loads') == loads
        assert not desktop_errors, desktop_errors
        print(f'Cinema & Guide validado: atalhos, mouse/toque, temas, fontes e capturas em {out}')
        browser.close()
finally:
    server.shutdown()
