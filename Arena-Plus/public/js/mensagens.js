/* Épico 3 — Mensagens. Uma tela para os três perfis:
   cliente (conversa com as arenas), funcionário (atende a arena) e administrador (supervisiona e responde). */
(async () => {
  const { h, ico, api, toast, limparErros, mostrarErros, ocupado, iniciar, atualizarAvisos } = window.Arena;
  const perfil = document.body.dataset.perfil;
  if (!(await iniciar({ perfil, pagina: 'mensagens' }))) return;

  const $ = (s) => document.querySelector(s);
  const cliente = perfil === 'usuario';
  const estado = { conversas: [], aberta: null, assinatura: '', filtro: 'todas', busca: '' };

  /* ---------- Datas ---------- */
  const hoje = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const ontem = () => new Date(Date.parse(`${hoje()}T12:00:00Z`) - 864e5).toISOString().slice(0, 10);
  const dataBr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const quando = (dt) => { const d = dt.slice(0, 10); return d === hoje() ? dt.slice(11, 16) : d === ontem() ? 'Ontem' : dataBr(d); };
  const rotuloDia = (d) => (d === hoje() ? 'Hoje' : d === ontem() ? 'Ontem' : `${dataBr(d)}/${d.slice(0, 4)}`);
  const iniciais = (n) => String(n || '?').split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const telefone = (t) => (t && t.length >= 10 ? `(${t.slice(0, 2)}) ${t.slice(2, -4)}-${t.slice(-4)}` : '');
  const minDe = (dt) => Date.parse(`${dt.replace(' ', 'T')}:00Z`) / 60000;
  const agoraMin = () => minDe(new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace('T', ' ').slice(0, 16));
  const minutosDesde = (dt) => Math.max(0, agoraMin() - minDe(dt));
  const espera = (dt) => { const m = minutosDesde(dt); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`; };

  /* =====================================================================
     Lista de conversas
     ===================================================================== */
  async function carregarLista() {
    const { ok, j } = await api('GET', '/api/mensagens/conversas');
    $('#conversas').removeAttribute('aria-busy');
    if (!ok) return;
    estado.conversas = j.conversas;
    $('#retencao').textContent = `Mensagens com mais de ${j.retencaoDias} dias são apagadas automaticamente.`;
    if (j.indicadores && $('#i-tempo')) {
      const t = j.indicadores.tempoMedioRespostaMin;
      $('#i-tempo').textContent = t == null ? '—' : t < 60 ? `${t} min` : `${Math.floor(t / 60)}h${String(t % 60).padStart(2, '0')}`;
      $('#i-conversas').textContent = j.indicadores.conversas;
      $('#i-aguardando').textContent = j.indicadores.aguardando;
      $('#i-atraso').textContent = j.indicadores.aguardandoMais15;
    }
    desenharLista();
  }

  function desenharLista() {
    const b = estado.busca.toLowerCase();
    const itens = estado.conversas.filter((c) => {
      if (cliente) return !b || c.arena.nome.toLowerCase().includes(b);
      if (estado.filtro === 'nao_lidas' && !c.naoLidas) return false;
      if (estado.filtro === 'aguardando' && !c.aguardandoDesde) return false;
      return !b || c.cliente.nome.toLowerCase().includes(b) || c.cliente.email.toLowerCase().includes(b) || (c.atendente || '').toLowerCase().includes(b);
    });
    if (!itens.length) {
      $('#conversas').replaceChildren(h('p', { class: 'vazio-hoje' },
        estado.conversas.length ? 'Nenhuma conversa com esse filtro.' : cliente ? 'Você ainda não conversou com nenhuma arena.' : 'Nenhum cliente enviou mensagem ainda.'));
      return;
    }
    $('#conversas').replaceChildren(...itens.map((c) => {
      const titulo = cliente ? c.arena.nome : c.cliente.nome;
      const previa = !c.ultima ? 'Nova conversa' : cliente
        ? `${c.ultima.minha ? 'Você' : c.ultima.autor}: ${c.ultima.texto}`
        : `${c.ultima.doCliente ? '' : `${c.ultima.autor.split(' ')[0]}: `}${c.ultima.texto}`;
      return h('button', {
        type: 'button', role: 'listitem', class: `conversa ${estado.aberta?.id === c.id ? 'ativa' : ''} ${c.naoLidas ? 'nao-lida' : ''}`,
        onclick: () => abrir(c.id),
      },
      h('span', { class: `avatar-mini ${cliente ? 'arena' : ''}`, 'aria-hidden': 'true' }, cliente ? ico('court', 'ico p') : iniciais(titulo)),
      h('span', { class: 'conversa-info' },
        h('span', { class: 'conversa-linha' }, h('b', {}, titulo), c.ultima && h('small', {}, quando(c.ultima.enviadaEm))),
        h('span', { class: 'previa' }, previa),
        !cliente && h('span', { class: 'conversa-meta' },
          c.atendente && h('span', {}, ico('user', 'ico p'), c.atendente.split(' ')[0]),
          c.aguardandoDesde && h('span', { class: 'aguardando' }, ico('clock', 'ico p'), `Aguardando ${espera(c.aguardandoDesde)}`))),
      c.naoLidas > 0 && h('span', { class: 'contador' }, c.naoLidas));
    }));
  }

  /* =====================================================================
     Conversa aberta
     ===================================================================== */
  async function abrir(id, { silencioso = false } = {}) {
    const { ok, j } = await api('GET', `/api/mensagens/conversas/${id}`);
    if (!ok) { if (!silencioso) toast(j.mensagem || 'Não foi possível abrir a conversa.', 'erro'); return; }
    const nova = estado.aberta?.id !== id;
    estado.aberta = j.conversa;
    // Só redesenha se algo mudou (mensagem nova ou confirmação de leitura).
    const assinatura = `${id}:${j.mensagens.length}:${j.mensagens.at(-1)?.id}:${j.mensagens.filter((m) => m.lida).length}`;
    if (!nova && assinatura === estado.assinatura) return;
    estado.assinatura = assinatura;
    $('#chat-vazio').hidden = true;
    $('#chat-aberto').hidden = false;
    $('#chat-app').classList.add('com-conversa');
    desenharCabecalho(j.conversa);
    desenharMensagens(j.mensagens, nova); // depois de visível, para conseguir rolar até a última mensagem
    if (nova) { history.replaceState(null, '', `?c=${id}`); $('#texto').focus(); }
    desenharLista();
    if (!silencioso || nova) { carregarLista(); atualizarAvisos?.(); }
  }

  function desenharCabecalho(c) {
    if (cliente) {
      $('#chat-avatar').replaceChildren(ico('court', 'ico p')); $('#chat-avatar').classList.add('arena');
      $('#chat-nome').textContent = c.arena;
      $('#chat-sub').textContent = 'Equipe de atendimento da arena';
    } else {
      $('#chat-avatar').textContent = iniciais(c.cliente.nome);
      $('#chat-nome').textContent = c.cliente.nome;
      $('#chat-sub').textContent = [c.cliente.email, telefone(c.cliente.telefone),
        `${c.reservasConcluidas} reserva${c.reservasConcluidas === 1 ? '' : 's'} concluída${c.reservasConcluidas === 1 ? '' : 's'}`,
        c.atendente && `Atendido por ${c.atendente}`].filter(Boolean).join(' · ');
    }
    const r = c.reserva;
    $('#chat-reserva').hidden = !r;
    if (r) $('#chat-reserva').replaceChildren(ico('cal', 'ico p'),
      `Sobre a reserva: ${r.quadra} · ${dataBr(r.inicio.slice(0, 10))}, ${r.inicio.slice(11)}–${r.fim.slice(11)}`);
  }

  function desenharMensagens(msgs, rolarAoFim) {
    const box = $('#chat-msgs');
    const pertoDoFim = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    // Lado direito: para o cliente, as dele; para a equipe, as da arena (de qualquer pessoa da equipe).
    const direita = (m) => (cliente ? m.lado === 'cliente' : m.lado === 'arena');
    const itens = [];
    let dia = null, anterior = null;
    for (const m of msgs) {
      const d = m.enviadaEm.slice(0, 10);
      if (d !== dia) { itens.push(h('div', { class: 'dia-sep' }, h('span', {}, rotuloDia(d)))); dia = d; anterior = null; }
      const lado = direita(m) ? 'dir' : 'esq';
      const mesmoAutor = anterior && anterior.autor === m.autor && anterior.lado === m.lado;
      // Nome de quem enviou: o cliente vê o nome de quem respondeu pela arena; a equipe vê quem escreveu.
      const mostrarNome = !mesmoAutor && !(m.minha && cliente);
      itens.push(h('div', { class: `msg ${lado} ${m.minha ? 'minha' : ''} ${mesmoAutor ? 'seguida' : ''}` },
        mostrarNome && h('b', { class: 'msg-autor' }, m.minha ? 'Você' : m.autor),
        h('div', { class: 'bolha' }, m.texto),
        h('small', { class: 'msg-hora' }, m.enviadaEm.slice(11, 16),
          m.minha && h('span', { class: `visto ${m.lida ? 'lido' : ''}`, title: m.lida ? 'Lida' : 'Enviada' }, m.lida ? '✓✓' : '✓'))));
      anterior = m;
    }
    if (!msgs.length) itens.push(h('p', { class: 'chat-dica' }, cliente
      ? 'Envie sua primeira mensagem. A equipe da arena responde por aqui.'
      : 'Nenhuma mensagem ainda.'));
    box.replaceChildren(...itens);
    if (rolarAoFim || pertoDoFim) box.scrollTop = box.scrollHeight;
  }

  /* ---------- Enviar ---------- */
  const texto = $('#texto');
  const ajustarAltura = () => { texto.style.height = 'auto'; texto.style.height = `${Math.min(texto.scrollHeight, 140)}px`; };
  texto.addEventListener('input', ajustarAltura);
  texto.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#f-envio').requestSubmit(); } });
  $('#f-envio').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = texto.value.trim();
    if (!t || !estado.aberta) return;
    const { ok, j } = await ocupado($('#enviar'), () => api('POST', `/api/mensagens/conversas/${estado.aberta.id}`, { texto: t }));
    if (!ok) return toast(j.mensagem || 'Não foi possível enviar.', 'erro');
    texto.value = ''; ajustarAltura(); texto.focus();
    estado.assinatura = '';
    await abrir(estado.aberta.id, { silencioso: true });
    carregarLista();
  });

  $('#voltar').addEventListener('click', () => {
    $('#chat-app').classList.remove('com-conversa');
    estado.aberta = null; estado.assinatura = '';
    history.replaceState(null, '', location.pathname);
    desenharLista();
  });

  /* ---------- Filtros e busca ---------- */
  document.querySelectorAll('[data-filtro]').forEach((b) => b.addEventListener('click', () => {
    estado.filtro = b.dataset.filtro;
    document.querySelectorAll('[data-filtro]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    desenharLista();
  }));
  $('#busca').addEventListener('input', (e) => { estado.busca = e.target.value.trim(); desenharLista(); });

  /* ---------- Cliente: nova conversa ---------- */
  async function iniciarConversa(arenaId, reservaId) {
    const { ok, j } = await api('POST', '/api/mensagens/conversas', { arenaId, reservaId });
    if (!ok) return toast(j.mensagem || 'Não foi possível abrir a conversa.', 'erro');
    await carregarLista();
    abrir(j.conversa.id);
  }
  if (cliente) {
    const dlg = $('#dlg-nova'), form = $('#f-nova');
    $('#nova').addEventListener('click', async () => {
      limparErros(form);
      const { ok, j } = await api('GET', '/api/arenas');
      if (!ok || !j.arenas.length) return toast('Nenhuma arena disponível no momento.', 'erro');
      $('#nv-arena').replaceChildren(...j.arenas.map((a) => h('option', { value: a.id }, a.nome)));
      dlg.showModal();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      dlg.close();
      iniciarConversa(Number($('#nv-arena').value));
    });
    dlg.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  }

  /* ---------- Início ---------- */
  await carregarLista();
  const p = new URLSearchParams(location.search);
  if (cliente && p.get('arena')) iniciarConversa(Number(p.get('arena')), Number(p.get('reserva')) || undefined);
  else if (p.get('c')) abrir(Number(p.get('c')));
  else if (window.innerWidth > 820 && estado.conversas[0]) abrir(estado.conversas[0].id);

  // Atualização automática: conversa aberta a cada 4 s, lista a cada 12 s.
  setInterval(() => { if (estado.aberta && !document.hidden) abrir(estado.aberta.id, { silencioso: true }); }, 4000);
  setInterval(() => { if (!document.hidden) carregarLista(); }, 12000);
})();
