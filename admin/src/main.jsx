import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../app/icons.js';
import './styles.css';

const MIN_SECONDS = 1;
const MAX_SECONDS = 87000;
const DAY_SECONDS = 86400;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json', 'X-Sintonia-Request': '1' } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 204) return null;
  let payload = {};
  try { payload = await response.json(); } catch { /* resposta sem JSON */ }
  if (!response.ok) {
    const error = payload.error || {};
    const result = new ApiError(response.status, error.code || 'REQUEST_FAILED', error.message || 'Não foi possível concluir a solicitação.');
    if (response.status === 401 && !['/api/admin/login', '/api/admin/session', '/api/admin/logout'].includes(path)) {
      window.dispatchEvent(new Event('sintonia:session-expired'));
    }
    throw result;
  }
  return payload;
}

function Icon({ name, className = '' }) {
  const html = window.TVIcons ? window.TVIcons.icon(name) : '';
  return <span aria-hidden="true" className={`icon ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

function App() {
  const [auth, setAuth] = useState('checking');
  const [screen, setScreen] = useState('program');
  const [user, setUser] = useState(null);
  const [error, setError] = useState('');
  const [channels, setChannels] = useState([]);
  const [selectedChannel, setSelectedChannel] = useState('');
  const [date, setDate] = useState(todayInSaoPaulo());
  const [schedule, setSchedule] = useState(null);
  const [loadingSchedule, setLoadingSchedule] = useState(false);
  const [composer, setComposer] = useState(false);
  const [urlText, setUrlText] = useState('');
  const [playlist, setPlaylist] = useState([]);
  const [urlErrors, setUrlErrors] = useState([]);
  const [resolving, setResolving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiLanguage, setAiLanguage] = useState('any');
  const [aiFilters, setAiFilters] = useState({ channel:'', publishedAfter:'', publishedBefore:'', order:'relevance', captions:false, hd:false });
  const [generationId, setGenerationId] = useState('');
  const [generation, setGeneration] = useState(null);
  const [startingGeneration, setStartingGeneration] = useState(false);
  const loadedGenerationRef = useRef('');
  const [channelForm, setChannelForm] = useState({ number: '', name: '', category: '', description: '', mark: '', color: '#3464f4' });
  const [creatingChannel, setCreatingChannel] = useState(false);

  useEffect(() => {
    let active = true;
    api('/api/admin/session').then(result => {
      if (!active) return;
      setUser(result.user);
      setAuth('signed-in');
    }).catch(() => { if (active) setAuth('signed-out'); });
    const expire = () => { setUser(null); setAuth('signed-out'); setError('Sua sessão expirou. Entre novamente.'); };
    window.addEventListener('sintonia:session-expired', expire);
    return () => { active = false; window.removeEventListener('sintonia:session-expired', expire); };
  }, []);

  useEffect(() => {
    const navigate = event => setScreen(event.detail === 'channels' ? 'channels' : 'program');
    window.addEventListener('sintonia:navigate', navigate);
    return () => window.removeEventListener('sintonia:navigate', navigate);
  }, []);

  useEffect(() => {
    if (auth !== 'signed-in') return;
    api('/api/channels').then(result => {
      setChannels(result.channels || []);
      setSelectedChannel(current => current && result.channels.some(channel => channel.id === current)
        ? current : (result.channels[0]?.id || ''));
    }).catch(handleError);
  }, [auth]);

  async function loadSchedule(channelId = selectedChannel, requestedDate = date) {
    if (!channelId || !requestedDate) { setSchedule(null); return; }
    setLoadingSchedule(true);
    setError('');
    try {
      const result = await api(`/api/channels/${encodeURIComponent(channelId)}/schedule?date=${encodeURIComponent(requestedDate)}`);
      setSchedule(result);
      setComposer(false);
      setPlaylist([]);
      setUrlText('');
      setUrlErrors([]);
    } catch (cause) { handleError(cause); }
    finally { setLoadingSchedule(false); }
  }

  useEffect(() => {
    if (auth === 'signed-in' && selectedChannel && date) loadSchedule(selectedChannel, date);
  }, [auth, selectedChannel, date]);

  useEffect(() => {
    if (auth !== 'signed-in' || !selectedChannel || !date) return;
    const savedId = localStorage.getItem(generationStorageKey(selectedChannel, date));
    if (savedId) { setGenerationId(savedId); setGeneration(null); }
    else { setGenerationId(''); setGeneration(null); }
  }, [auth, selectedChannel, date]);

  useEffect(() => {
    if (!generationId || auth !== 'signed-in') return;
    let active = true;
    let timer;
    const poll = async () => {
      try {
        const result = await api(`/api/admin/ai/generations/${encodeURIComponent(generationId)}`);
        if (!active) return;
        const current = result.generation;
        setGeneration(current);
        if (current.status === 'ready') {
          if (loadedGenerationRef.current !== generationId) {
            loadedGenerationRef.current = generationId;
            setAiPrompt(current.prompt || '');
            setAiLanguage(current.languageCode || 'any');
            setAiFilters({ channel:'', publishedAfter:'', publishedBefore:'', order:'relevance', captions:false, hd:false, ...(current.searchFilters || {}) });
            setPlaylist((current.result?.videos || []).map((video, index) => ({ ...video, _entryId:`ai-${generationId}-${index}` })));
            setComposer(true);
          }
          return;
        }
        if (['failed', 'interrupted'].includes(current.status)) return;
      } catch (cause) { if (active && cause.status !== 401) handleError(cause); }
      if (active) timer = setTimeout(poll, 2000);
    };
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [generationId, auth]);

  function handleError(cause) {
    setError(cause?.message || 'O servidor não respondeu. Verifique a conexão e tente novamente.');
  }

  async function submitLogin(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    try {
      const result = await api('/api/admin/login', {
        method: 'POST', body: JSON.stringify({ username: form.get('username'), password: form.get('password') })
      });
      setUser(result.user);
      setAuth('signed-in');
    } catch (cause) { handleError(cause); }
  }

  async function signOut() {
    setError('');
    try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); }
    catch (cause) { if (cause.status !== 401) handleError(cause); }
    setUser(null);
    setAuth('signed-out');
    setChannels([]);
  }

  async function refreshChannels(selectId) {
    const result = await api('/api/channels');
    setChannels(result.channels || []);
    if (selectId) setSelectedChannel(selectId);
  }

  async function createChannel(event) {
    event.preventDefault();
    setCreatingChannel(true);
    setError('');
    try {
      const payload = {
        number: Number(channelForm.number), name: channelForm.name,
        category: channelForm.category, description: channelForm.description,
        mark: channelForm.mark, color: channelForm.color
      };
      const result = await api('/api/admin/channels', { method: 'POST', body: JSON.stringify(payload) });
      await refreshChannels(result.channel.id);
      setChannelForm({ number: '', name: '', category: '', description: '', mark: '', color: '#3464f4' });
      setScreen('program');
    } catch (cause) { handleError(cause); }
    finally { setCreatingChannel(false); }
  }

  async function resolveUrls(event) {
    event.preventDefault();
    const urls = urlText.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (!urls.length) { setUrlErrors([{ message: 'Cole ao menos uma URL do YouTube.' }]); return; }
    setResolving(true);
    setUrlErrors([]);
    setError('');
    try {
      const result = await api('/api/admin/videos/resolve', { method: 'POST', body: JSON.stringify({ urls }) });
      const failures = [];
      const accepted = [];
      result.results.forEach((item, index) => {
        if (!item.ok) failures.push({ key: `${index}-${item.url}`, url: item.url, message: item.error?.message || 'URL inválida.' });
        else accepted.push({ ...item.video, _entryId: `${Date.now()}-${index}-${Math.random()}` });
      });
      setPlaylist(current => [...current, ...accepted]);
      setUrlErrors(failures);
      if (accepted.length) setUrlText('');
    } catch (cause) { handleError(cause); }
    finally { setResolving(false); }
  }

  function moveEntry(index, direction) {
    setPlaylist(current => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function removeEntry(entryId) {
    setPlaylist(current => current.filter(item => item._entryId !== entryId));
  }

  async function saveSchedule() {
    setSaving(true);
    setError('');
    try {
      await api(`/api/admin/channels/${encodeURIComponent(selectedChannel)}/schedules`, {
        method: 'POST', body: JSON.stringify({ date, videoIds: playlist.map(item => item.videoId), ...(generation?.status === 'ready' ? { generationId:generation.id } : {}) })
      });
      if (generation?.status === 'ready') localStorage.removeItem(generationStorageKey(selectedChannel, date));
      setGeneration(null); setGenerationId('');
      await loadSchedule(selectedChannel, date);
    } catch (cause) {
      handleError(cause);
      if (cause.status === 409 && generation?.status === 'ready') {
        // Keep the generated preview available for review when another writer won the date race.
      } else if (cause.status === 409) {
        await loadSchedule(selectedChannel, date);
        setError(cause.message);
      }
    } finally { setSaving(false); }
  }

  async function startGeneration() {
    if (!aiPrompt.trim() && !aiFilters.channel.trim()) { setError('Descreva o conteúdo ou informe um canal do YouTube.'); return; }
    const idempotencyKey = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setStartingGeneration(true); setError(''); setGeneration(null); setPlaylist([]); loadedGenerationRef.current = '';
    try {
      const result = await api('/api/admin/ai/generations', { method:'POST', body:JSON.stringify({ channelId:selectedChannel, date, prompt:aiPrompt, languageCode:aiLanguage, searchFilters:aiFilters, idempotencyKey }) });
      const id = result.generation.id;
      localStorage.setItem(generationStorageKey(selectedChannel, date), id);
      setGenerationId(id); setGeneration(result.generation);
    } catch (cause) { handleError(cause); }
    finally { setStartingGeneration(false); }
  }

  if (auth === 'checking') return <div className="session-check"><div className="spinner" />Verificando sessão</div>;
  if (auth !== 'signed-in') return <Login error={error} onSubmit={submitLogin} />;

  const channel = channels.find(item => item.id === selectedChannel);
  const exactSavedSchedule = schedule && !schedule.offAir && !schedule.isFallback;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark"><Icon name="tv" /></span><span>Sintonia<small>PAINEL DE CONTROLE</small></span></div>
        <div className="nav-label">GERENCIAR</div>
        <button className={`nav-item ${screen === 'program' ? 'active' : ''}`} onClick={() => setScreen('program')}><Icon name="schedule" />Programação</button>
        <button className={`nav-item ${screen === 'channels' ? 'active' : ''}`} onClick={() => setScreen('channels')}><Icon name="tv" />Canais<span className="nav-count">{channels.length}</span></button>
        <div className="sidebar-bottom"><div className="server-indicator"><i />Servidor conectado</div><p>Grades manuais<br />fuso de Brasília</p></div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="mobile-brand"><span className="brand-mark"><Icon name="tv" /></span>Sintonia</div>
          <div className="breadcrumb"><span>Administração</span><b>/</b><strong>{screen === 'program' ? 'Programação' : 'Canais'}</strong></div>
          <div className="account"><span className="avatar">{user?.username?.slice(0, 1).toUpperCase() || 'A'}</span><span className="account-name">{user?.username || 'admin'}<small>Administrador</small></span><button className="icon-button signout" onClick={signOut} title="Sair" aria-label="Sair"><Icon name="close" /></button></div>
        </header>

        <div className="page-content">
          {error && <div role="alert" className="alert alert-error"><Icon name="info" /><span>{error}</span><button onClick={() => setError('')} aria-label="Fechar aviso">×</button></div>}
          {screen === 'program' ? (
            <ProgramPage
              channels={channels} channel={channel} selectedChannel={selectedChannel} setSelectedChannel={setSelectedChannel}
              date={date} setDate={setDate} schedule={schedule} loadingSchedule={loadingSchedule} reload={() => loadSchedule()}
              composer={composer} setComposer={setComposer} urlText={urlText} setUrlText={setUrlText}
              playlist={playlist} resolving={resolving} saving={saving} urlErrors={urlErrors}
              resolveUrls={resolveUrls} moveEntry={moveEntry} removeEntry={removeEntry} saveSchedule={saveSchedule}
              aiPrompt={aiPrompt} setAiPrompt={setAiPrompt} aiLanguage={aiLanguage} setAiLanguage={setAiLanguage} aiFilters={aiFilters} setAiFilters={setAiFilters} generation={generation} startingGeneration={startingGeneration} startGeneration={startGeneration}
              canCreate={!exactSavedSchedule}
            />
          ) : (
            <ChannelsPage channels={channels} form={channelForm} setForm={setChannelForm} onSubmit={createChannel} busy={creatingChannel} />
          )}
        </div>
      </main>
    </div>
  );
}

function Login({ error, onSubmit }) {
  return (
    <main className="login-page">
      <section className="login-story">
        <div className="brand login-brand"><span className="brand-mark"><Icon name="tv" /></span><span>Sintonia<small>ADMINISTRAÇÃO</small></span></div>
        <div className="story-copy"><span className="story-kicker">SUA TV, SUA GRADE</span><h1>Uma programação<br />com a sua sintonia.</h1><p>Organize canais e monte grades diárias para a sua TV.</p></div>
        <div className="story-footer">Back office local · America/Sao_Paulo</div>
        <div className="story-orb orb-one" /><div className="story-orb orb-two" />
      </section>
      <section className="login-form-wrap">
        <form className="login-card" onSubmit={onSubmit}>
          <div className="login-icon"><Icon name="schedule" /></div>
          <span className="eyebrow">BEM-VINDO DE VOLTA</span>
          <h2>Entrar no painel</h2>
          <p>Use suas credenciais para continuar.</p>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <label>Usuário<input autoComplete="username" name="username" required autoFocus placeholder="admin" /></label>
          <label>Senha<input autoComplete="current-password" name="password" type="password" required placeholder="••••••••" /></label>
          <button className="primary-button login-submit" type="submit">Entrar <span>→</span></button>
          <div className="login-footnote"><span className="lock-dot">✓</span> Sessão privada e protegida</div>
        </form>
      </section>
    </main>
  );
}

function ProgramPage(props) {
  const { channels, channel, selectedChannel, setSelectedChannel, date, setDate, schedule, loadingSchedule, reload,
    composer, setComposer, urlText, setUrlText, playlist, resolving, saving, urlErrors, resolveUrls, moveEntry,
    removeEntry, saveSchedule, canCreate, aiPrompt, setAiPrompt, aiLanguage, setAiLanguage, aiFilters, setAiFilters, generation, startingGeneration, startGeneration } = props;
  const projection = useMemo(() => projectPlaylist(playlist), [playlist]);

  return (
    <>
      <div className="page-heading">
        <div><span className="eyebrow">GRADE DIÁRIA</span><h1>Programação</h1><p>Consulte a grade no ar ou monte uma programação manual.</p></div>
        <div className="timezone-chip"><Icon name="schedule" /> America/Sao_Paulo</div>
      </div>

      <section className="panel query-panel">
        <div className="query-field channel-query"><label htmlFor="channel-query">Canal</label><div className="select-wrap"><Icon name="tv" /><select id="channel-query" value={selectedChannel} onChange={event => setSelectedChannel(event.target.value)} disabled={!channels.length}>
          {!channels.length && <option value="">Nenhum canal cadastrado</option>}
          {channels.map(item => <option value={item.id} key={item.id}>{String(item.number).padStart(3, '0')} · {item.name}</option>)}
        </select></div></div>
        <div className="query-field date-query"><label htmlFor="schedule-date">Data da grade</label><input id="schedule-date" type="date" value={date} onChange={event => setDate(event.target.value)} /></div>
        <button className="secondary-button query-refresh" onClick={reload} disabled={!channel || loadingSchedule}><Icon name="next" />Consultar</button>
      </section>

      {loadingSchedule ? <section className="loading-card"><div className="spinner" />Consultando grade...</section> : !channel ? (
        <section className="empty-card"><div className="empty-icon"><Icon name="tv" /></div><h2>Cadastre seu primeiro canal</h2><p>Depois, você poderá consultar ou criar uma grade diária.</p><button className="primary-button" onClick={() => window.dispatchEvent(new CustomEvent('sintonia:open-channels'))}>Ir para Canais</button></section>
      ) : exactSchedule(schedule) ? (
        <SavedSchedule schedule={schedule} channel={channel} />
      ) : (
        <>
          {schedule?.offAir ? <div className="notice notice-neutral"><span className="notice-symbol">i</span><div><strong>Canal fora do ar</strong><p>{schedule.offAirReason === 'VIDEO_NOT_EMBEDDABLE' ? 'O YouTube bloqueou todos os vídeos da grade anterior. Monte uma nova programação para esta data.' : 'Não existe uma grade salva nesta data ou antes dela.'}</p></div></div> : schedule && <div className="notice notice-fallback"><span className="notice-symbol">↶</span><div><strong>Grade anterior em vigor</strong><p>Sem programação salva para {formatDate(date)}. A consulta usa a grade de {formatDate(schedule.sourceDate)}. Criar uma grade para esta data substituirá o fallback.</p></div></div>}
          {schedule && !schedule.offAir && <SavedSchedule schedule={schedule} channel={channel} />}
          {!composer ? (
            <section className="create-card"><div className="create-card-icon"><Icon name="schedule" /></div><div><span className="eyebrow">NOVA PROGRAMAÇÃO</span><h2>Monte a grade de {formatDate(date)}</h2><p>Adicione vídeos, organize a ordem e confira os horários antes de salvar.</p></div><button className="primary-button" onClick={() => setComposer(true)}>Montar programação <span>→</span></button></section>
          ) : (
            <section className="composer">
              <div className="composer-title"><div><span className="eyebrow">NOVA PROGRAMAÇÃO</span><h2>{channel.name} <span className="heading-date">· {formatDate(date)}</span></h2></div><button className="text-button" onClick={() => setComposer(false)}>Cancelar</button></div>

              <section className="ai-generation-panel">
                <label htmlFor="ai-prompt">Buscar vídeos no YouTube <span>{aiPrompt.length}/4000</span></label>
                <textarea id="ai-prompt" rows="3" maxLength="4000" value={aiPrompt} onChange={event => setAiPrompt(event.target.value)} placeholder="Ex.: Inglês B1, listening e conversação, vídeos entre 10 minutos e 3 horas." disabled={startingGeneration || ['queued','running'].includes(generation?.status)} />
                <div className="ai-language-field"><label htmlFor="ai-language">Idioma do vídeo</label><select id="ai-language" value={aiLanguage} onChange={event => setAiLanguage(event.target.value)} disabled={startingGeneration || ['queued','running'].includes(generation?.status)}><option value="any">Qualquer idioma</option><option value="pt">Português</option><option value="en">Inglês</option><option value="es">Espanhol</option><option value="fr">Francês</option><option value="de">Alemão</option><option value="it">Italiano</option><option value="ja">Japonês</option><option value="ko">Coreano</option><option value="zh">Chinês</option></select><small>Com idioma escolhido, vídeos sem metadado de áudio correspondente são descartados.</small></div>
                <div className="ai-search-filters">
                  <label className="ai-filter-channel">Canal do YouTube<input type="text" value={aiFilters.channel} onChange={event => setAiFilters(current => ({ ...current, channel:event.target.value }))} placeholder="@canal, ID ou link do canal" disabled={startingGeneration || ['queued','running'].includes(generation?.status)} /><small>Você pode buscar só pelo canal, sem texto.</small></label>
                  <label>Publicado a partir de · Brasília<input type="date" value={aiFilters.publishedAfter} max={aiFilters.publishedBefore || undefined} onChange={event => setAiFilters(current => ({ ...current, publishedAfter:event.target.value }))} disabled={startingGeneration || ['queued','running'].includes(generation?.status)} /></label>
                  <label>Publicado até · Brasília<input type="date" value={aiFilters.publishedBefore} min={aiFilters.publishedAfter || undefined} onChange={event => setAiFilters(current => ({ ...current, publishedBefore:event.target.value }))} disabled={startingGeneration || ['queued','running'].includes(generation?.status)} /></label>
                  <label>Ordenar por<select value={aiFilters.order} onChange={event => setAiFilters(current => ({ ...current, order:event.target.value }))} disabled={startingGeneration || ['queued','running'].includes(generation?.status)}><option value="relevance">Relevância</option><option value="date">Mais recentes</option><option value="viewCount">Mais vistos</option><option value="rating">Melhor avaliados</option><option value="title">Título</option></select></label>
                  <label className="ai-filter-check"><input type="checkbox" checked={aiFilters.captions} onChange={event => setAiFilters(current => ({ ...current, captions:event.target.checked }))} disabled={startingGeneration || ['queued','running'].includes(generation?.status)} /> Exigir legendas</label>
                  <label className="ai-filter-check"><input type="checkbox" checked={aiFilters.hd} onChange={event => setAiFilters(current => ({ ...current, hd:event.target.checked }))} disabled={startingGeneration || ['queued','running'].includes(generation?.status)} /> Somente HD</label>
                </div>
                <div className="ai-generation-actions"><button className="secondary-button" onClick={startGeneration} disabled={startingGeneration || ['queued','running'].includes(generation?.status) || (!aiPrompt.trim() && !aiFilters.channel.trim())}>{startingGeneration || ['queued','running'].includes(generation?.status) ? <><span className="button-spinner" />Buscando vídeos</> : 'Buscar vídeos'}</button><span>Aplicamos 10 min a 3 h, vídeos públicos e incorporáveis. O filtro de legendas não define o idioma delas. Nada é salvo até você revisar.</span></div>
                {generation?.status === 'queued' || generation?.status === 'running' ? <p className="ai-status" role="status">{generation.status === 'queued' ? 'Na fila' : `Processando · ${stageLabel(generation.stage)}`}</p> : null}
                {['failed','interrupted'].includes(generation?.status) && <p className="ai-status ai-error" role="alert">{generation.errorMessage || 'A geração foi interrompida.'} Você pode iniciar outra tentativa.</p>}
                {generation?.status === 'ready' && <div className="ai-result-summary"><strong>Lista pronta · {generation.result?.summary?.selectedCount || playlist.length} vídeos</strong><span>YouTube Data API: {generation.usage?.youtube?.searchRequests || 0} páginas de busca · {generation.usage?.youtube?.videoListRequests || 0} consultas de metadados · {generation.usage?.youtube?.candidatesApproved || 0} vídeos aprovados</span>{generation.constraints?.minDurationSeconds || generation.constraints?.maxDurationSeconds ? <small>Faixa aplicada: {generation.constraints.minDurationSeconds ? formatDuration(generation.constraints.minDurationSeconds) : 'sem mínimo'} a {generation.constraints.maxDurationSeconds ? formatDuration(generation.constraints.maxDurationSeconds) : 'sem máximo'}</small> : null}{(generation.result?.warnings || []).map((warning, index) => <small key={index}>{warning}</small>)}</div>}
              </section>

              <form className="url-entry" onSubmit={resolveUrls}>
                <label htmlFor="video-urls">URLs do YouTube <span>uma URL por linha</span></label>
                <div className="url-input-row"><textarea id="video-urls" rows="3" value={urlText} onChange={event => setUrlText(event.target.value)} placeholder={'https://www.youtube.com/watch?v=...\nhttps://youtu.be/...'} disabled={resolving || saving} /><button className="secondary-button" type="submit" disabled={resolving || saving || !urlText.trim()}>{resolving ? <><span className="button-spinner" />Consultando</> : <><Icon name="info" />Consultar vídeos</>}</button></div>
                <p className="field-hint">Aceitamos links de vídeos do YouTube e Shorts. A consulta confirma duração e permissão de incorporação.</p>
              </form>

              {urlErrors.length > 0 && <div className="resolve-errors" role="status"><strong>Algumas URLs não puderam ser adicionadas</strong>{urlErrors.map(item => <p key={item.key || item.message}><span>{item.url}</span>{item.message}</p>)}</div>}

              <div className="playlist-heading"><div><h3>Ordem da programação</h3><p>Use Subir e Descer para ajustar cada ocorrência.</p></div><span className="playlist-count">{playlist.length} {playlist.length === 1 ? 'vídeo' : 'vídeos'}</span></div>
              {playlist.length === 0 ? <div className="playlist-empty"><span>＋</span><div><strong>Sua grade começa aqui</strong><p>Consulte URLs para adicionar vídeos à programação.</p></div></div> : (
                <div className="playlist-table-wrap"><table className="playlist-table"><thead><tr><th>ORDEM E VÍDEO</th><th>DURAÇÃO</th><th>HORÁRIO PREVISTO</th><th aria-label="Ações" /></tr></thead><tbody>
                  {projection.entries.map((entry, index) => <tr key={entry._entryId} className={entry.omitted ? 'row-omitted' : ''}>
                    <td><div className="video-cell"><span className="position-number">{String(index + 1).padStart(2, '0')}</span><span className="video-copy"><strong>{entry.title || 'Vídeo sem título'}</strong><small>{entry.author || entry.videoId}</small><small><a href={entry.url || `https://www.youtube.com/watch?v=${entry.videoId}`} target="_blank" rel="noreferrer">Abrir no YouTube ↗</a></small>{entry.omitted && <small className="omitted-label">Depois da virada · não será exibido</small>}</span></div></td>
                    <td><span className="duration-cell">{formatDuration(entry.durationSeconds)}</span></td>
                    <td>{entry.omitted ? <span className="schedule-time muted-time">—</span> : <span className="schedule-time">{clockAt(entry.startSecond)} <i>→</i> {clockAt(entry.endSecond)}</span>}</td>
                    <td><div className="row-actions"><button className="small-control" title="Subir" aria-label={`Subir ${entry.title}`} onClick={() => moveEntry(index, -1)} disabled={index === 0 || resolving || saving}>↑</button><button className="small-control" title="Descer" aria-label={`Descer ${entry.title}`} onClick={() => moveEntry(index, 1)} disabled={index === playlist.length - 1 || resolving || saving}>↓</button><button className="small-control remove-control" title="Remover" aria-label={`Remover ${entry.title}`} onClick={() => removeEntry(entry._entryId)} disabled={resolving || saving}>×</button></div></td>
                  </tr>)}
                </tbody></table></div>
              )}

              <div className={`duration-summary ${projection.valid ? 'summary-valid' : 'summary-invalid'}`}>
                <div className="total-block"><span>DURAÇÃO DA LISTA-BASE</span><strong>{formatDuration(projection.total)}</strong></div>
                <div className="difference-block"><span>DIFERENÇA PARA 24 H</span><strong>{projection.difference === 0 ? '±' : projection.difference > 0 ? '−' : '+'}{formatDuration(Math.abs(projection.difference))}</strong></div>
                <div className="summary-status"><span className="status-check">{projection.valid ? '✓' : '!'}</span><span>{projection.valid ? (projection.total < DAY_SECONDS ? 'Repetição automática até 24 h' : 'Pronta para salvar') : `Permitido: até ${formatDuration(MAX_SECONDS)}`}</span></div>
              </div>
              <div className="fill-note"><span>i</span><p>{projection.fillMessage}</p></div>
              <div className="composer-footer"><span>{projection.valid ? 'A grade será normalizada para 24 horas antes de salvar.' : 'Ajuste a duração da lista para liberar o salvamento.'}</span><button className="primary-button save-button" onClick={saveSchedule} disabled={!projection.valid || !playlist.length || resolving || saving}>{saving ? <><span className="button-spinner" />Salvando</> : <>Salvar programação <span>→</span></>}</button></div>
            </section>
          )}
        </>
      )}
    </>
  );
}

function SavedSchedule({ schedule, channel }) {
  return <section className="saved-panel">
    <div className="saved-header"><div><span className="eyebrow">PROGRAMAÇÃO SALVA</span><h2>{channel.name} <span className="heading-date">· {formatDate(schedule.requestedDate)}</span></h2><p>{schedule.isFallback ? `Exibindo em somente leitura a grade de ${formatDate(schedule.sourceDate)}.` : 'Grade vinculada à data selecionada e somente leitura.'}</p></div><div className="saved-badges">{schedule.isDemo && <span className="demo-badge">DEMONSTRAÇÃO</span>}<span className="saved-badge"><i />Salva</span></div></div>
    <div className="saved-stats"><div><span>ITENS NA GRADE</span><strong>{schedule.items.length}</strong></div><div><span>DURAÇÃO BASE</span><strong>{formatDuration(schedule.baseDurationSeconds)}</strong></div><div><span>ORIGEM</span><strong>{schedule.sourceDate === schedule.requestedDate ? 'Data selecionada' : formatDate(schedule.sourceDate)}</strong></div></div>
    {schedule.offAirReason === 'VIDEO_NOT_EMBEDDABLE' ? <p>Canal fora do ar. O YouTube bloqueou a reprodução incorporada de todos os vídeos desta grade.</p> : <div className="saved-table-wrap"><table className="saved-table"><thead><tr><th>INÍCIO</th><th>VÍDEO</th><th>AUTOR</th><th>DURAÇÃO</th><th>FIM</th></tr></thead><tbody>
      {schedule.items.map(item => <tr key={`${item.position}-${item.videoId}`}><td className="saved-time">{clockAt(item.startSecond)}</td><td><strong>{item.title}</strong>{item.isRepeat && <span className="repeat-label">REPETIÇÃO</span>}</td><td>{item.author || '—'}</td><td>{formatDuration(item.endSecond - item.startSecond)}{item.sourceDurationSeconds > item.endSecond - item.startSecond && <small className="cut-label"> de {formatDuration(item.sourceDurationSeconds)}</small>}</td><td className="saved-time">{clockAt(item.endSecond)}</td></tr>)}
    </tbody></table></div>}
    {schedule.isFallback && <div className="saved-fallback">Grade de {formatDate(schedule.sourceDate)} aplicada como fallback para esta data.</div>}
  </section>;
}

function ChannelsPage({ channels, form, setForm, onSubmit, busy }) {
  const update = event => setForm(current => ({ ...current, [event.target.name]: event.target.value }));
  return <>
    <div className="page-heading"><div><span className="eyebrow">CATÁLOGO</span><h1>Canais</h1><p>Crie e consulte os canais da sua programação.</p></div><span className="count-chip">{channels.length} canais</span></div>
    <div className="channels-layout">
      <section className="panel channel-list-panel"><div className="section-heading"><div><h2>Canais cadastrados</h2><p>Ordenados pelo número do canal</p></div><span className="small-count">{channels.length}</span></div>
        {channels.length ? <div className="channel-list">{channels.map(channel => <div className="channel-card" key={channel.id}><span className="channel-mark" style={{ '--channel-color': channel.color }}>{channel.mark || channel.name.slice(0, 1)}</span><span className="channel-card-copy"><strong>{channel.name}</strong><small>{channel.category || 'Geral'}{channel.description ? ` · ${channel.description}` : ''}</small></span><span className="channel-number-tag">{String(channel.number).padStart(3, '0')}</span></div>)}</div> : <div className="empty-inline"><Icon name="tv" /><strong>Nenhum canal cadastrado</strong><span>Crie o primeiro canal ao lado.</span></div>}
      </section>
      <section className="panel create-channel-panel"><div className="section-heading"><div><h2>Novo canal</h2><p>Os campos com * são obrigatórios.</p></div><span className="add-symbol">＋</span></div>
        <form className="channel-form" onSubmit={onSubmit}>
          <label>Número do canal *<input name="number" type="number" min="1" step="1" required value={form.number} onChange={update} placeholder="Ex.: 104" /></label>
          <label>Nome do canal *<input name="name" required value={form.name} onChange={update} placeholder="Ex.: Cinema independente" /></label>
          <label>Categoria<input name="category" value={form.category} onChange={update} placeholder="Ex.: Filmes" /></label>
          <label>Identificação curta<input name="mark" maxLength="4" value={form.mark} onChange={update} placeholder="Ex.: CI" /></label>
          <label className="wide-field">Descrição<textarea name="description" rows="2" value={form.description} onChange={update} placeholder="Uma frase sobre este canal" /></label>
          <label className="color-field">Cor do canal<input name="color" type="color" value={form.color} onChange={update} /><span>{form.color}</span></label>
          <button className="primary-button channel-submit" type="submit" disabled={busy}>{busy ? <><span className="button-spinner" />Criando</> : 'Criar canal'}</button>
        </form>
      </section>
    </div>
  </>;
}

function exactSchedule(schedule) { return schedule && schedule.sourceDate && !schedule.isFallback; }

function projectPlaylist(playlist) {
  const total = playlist.reduce((sum, item) => sum + (Number(item.durationSeconds) || 0), 0);
  let cursor = 0;
  const entries = playlist.map(item => {
    const startSecond = cursor;
    const endSecond = Math.min(cursor + item.durationSeconds, DAY_SECONDS);
    const omitted = startSecond >= DAY_SECONDS;
    if (!omitted) cursor = endSecond;
    return { ...item, startSecond: Math.min(startSecond, DAY_SECONDS), endSecond, omitted };
  });
  const difference = total - DAY_SECONDS;
  const valid = total >= MIN_SECONDS && total <= MAX_SECONDS;
  let fillMessage = 'Adicione vídeos para ver como a lista será ajustada ao dia.';
  if (playlist.length && total < DAY_SECONDS) {
    const gap = DAY_SECONDS - total;
    const fullLoops = Math.floor(gap / total);
    const tail = gap % total;
    fillMessage = `Faltam ${formatDuration(gap)}. A lista inteira será repetida na mesma ordem${fullLoops ? ` por mais ${fullLoops} ${fullLoops === 1 ? 'vez' : 'vezes'}` : ''}${tail ? `${fullLoops ? ' e' : ''} até completar o restante` : ''}; a última exibição termina às 00:00.`;
  } else if (playlist.length && total === DAY_SECONDS) {
    fillMessage = 'A lista já ocupa exatamente 24 horas e termina às 00:00.';
  } else if (playlist.length && total > DAY_SECONDS) {
    fillMessage = `A lista ultrapassa a virada em ${formatDuration(total - DAY_SECONDS)}. O vídeo que estiver no ar às 00:00 será cortado; itens posteriores não entram no dia.`;
  }
  return { total, difference, valid, entries, fillMessage };
}

function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remaining = safe % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remaining).padStart(2, '0')}`;
}

function clockAt(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safe / 3600) % 24;
  const minutes = Math.floor((safe % 3600) / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function formatDate(value) {
  if (!value) return '—';
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)));
}

function todayInSaoPaulo() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function generationStorageKey(channelId, date) { return `sintonia-youtube-generation:${channelId}:${date}`; }
function stageLabel(stage) { return ({ interpreting:'preparando a busca', searching:'buscando vídeos no YouTube', evaluating:'validando metadados', scheduling:'montando a grade' })[stage] || 'iniciando'; }

window.addEventListener('sintonia:open-channels', () => {
  window.dispatchEvent(new CustomEvent('sintonia:navigate', { detail: 'channels' }));
});

const root = createRoot(document.getElementById('root'));
root.render(<App />);
