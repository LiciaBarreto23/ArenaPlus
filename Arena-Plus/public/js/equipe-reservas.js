/* Gestão de reservas da arena. Funcionário (Épico 4): balcão (US11/US12), gerenciar aluguéis (US13),
   check-in/out (US14), bloqueio de horários (US15) e ocorrências (US16).
   Administrador (US18): a mesma gestão, sem o painel de check-in do dia e com o resumo do período. */
(async () => {
  const { h, ico, api, moeda, faixaDaHora, valorReserva, duracao, dataLonga, dataCurta, toast, limparErros, mostrarErros, ocupado, confirmar, iniciar } = window.Arena;
  const perfil = document.body.dataset.perfil || 'funcionario';
  if (!(await iniciar({ perfil, pagina: 'reservas' }))) return;

  const $ = (s) => document.querySelector(s);
  const emMin = (t) => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
  const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const diaUTC = (d) => Date.UTC(...d.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0)));
  const minNoDia = (dt, dia) => (diaUTC(dt.slice(0, 10)) - diaUTC(dia)) / 60000 + emMin(dt.slice(11));
  const somarDias = (d, n) => new Date(diaUTC(d) + n * 864e5).toISOString().slice(0, 10);
  const fechaMin = (q) => (q.horaFechamento === '00:00' ? 1440 : emMin(q.horaFechamento));
  const telefone = (t) => (t && t.length >= 10 ? `(${t.slice(0, 2)}) ${t.slice(2, -4)}-${t.slice(-4)}` : t || '—');
  const dataHora = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)} às ${s.slice(11, 16)}` : '—');
  const iniciais = (n) => n.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const STATUS = {
    pendente: ['terra', 'A confirmar'], confirmada: ['verde', 'Confirmada'], em_andamento: ['azul', 'Em quadra'],
    concluida: ['cinza', 'Concluída'], cancelada: ['erro', 'Cancelada'], nao_compareceu: ['cinza', 'Não compareceu'],
  };
  const selo = (s) => h('span', { class: `selo ${STATUS[s][0]}` }, STATUS[s][1]);

  let hojeDados = null; // agenda de hoje (painel de check-in)
  const atualizarTudo = () => Promise.all([agenda.recarregar(), carregarHoje()]);

  /* =====================================================================
     Agenda (componente compartilhado com o administrador)
     ===================================================================== */
  const agenda = window.ArenaAgenda({
    endpoint: '/api/equipe/agenda', endpointLista: '/api/equipe/reservas', visao: document.body.dataset.visaoInicial || 'dia',
    dica: 'Clique numa reserva para gerenciar, ou num horário livre para reservar.',
    aoClicarReserva: (r) => abrirDetalhe(r.id),
    aoClicarLivre: (pre) => abrirReserva(null, pre),
    aoClicarBloqueio: removerBloqueio,
  });

  /* =====================================================================
     Hoje: próximos check-ins e quadras em uso
     ===================================================================== */
  async function carregarHoje() {
    if (!$('#checkins')) return; // só a tela do funcionário tem o painel do dia
    const hoje = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const { ok, j } = await api('GET', `/api/equipe/agenda?inicio=${hoje}&dias=1`);
    if (!ok) return;
    hojeDados = j;
    const agoraMin = emMin(j.agora.slice(11));
    const nomeQuadra = (id) => j.quadras.find((q) => q.id === id)?.nome ?? '';
    const aguardando = j.reservas.filter((r) => ['pendente', 'confirmada'].includes(r.status) && !r.checkinEm && minNoDia(r.fim, hoje) > agoraMin);
    const emQuadra = j.reservas.filter((r) => r.status === 'em_andamento');

    const linha = (r, botao, extra) => h('div', { class: `item-hoje ${extra?.classe ?? ''}` },
      h('span', { class: 'avatar-mini', 'aria-hidden': 'true' }, iniciais(r.cliente.nome)),
      h('button', { type: 'button', class: 'item-info', onclick: () => abrirDetalhe(r.id) },
        h('b', {}, r.cliente.nome),
        h('small', {}, `${nomeQuadra(r.quadraId)} · ${r.modalidade} · ${r.inicio.slice(11)}–${r.fim.slice(11)}`, extra?.nota && h('em', {}, extra.nota))),
      botao);

    $('#n-checkins').textContent = aguardando.length || '';
    $('#checkins').replaceChildren(...(aguardando.length ? aguardando.map((r) => {
      const ini = minNoDia(r.inicio, hoje);
      const atrasado = agoraMin > ini, liberado = agoraMin >= ini - 30;
      return linha(r,
        h('button', { class: 'btn sm', type: 'button', disabled: !liberado, title: liberado ? null : 'Liberado 30 min antes do início', onclick: (e) => fazer(e.currentTarget, 'POST', `/api/equipe/reservas/${r.id}/checkin`) }, ico('login', 'ico p'), 'Check-in'),
        { classe: atrasado ? 'atrasado' : '', nota: atrasado ? ` · atrasado ${agoraMin - ini} min` : ini - agoraMin <= 60 ? ` · em ${ini - agoraMin} min` : '' });
    }) : [h('p', { class: 'vazio-hoje' }, 'Nenhum check-in pendente para hoje.')]));

    $('#n-emquadra').textContent = emQuadra.length || '';
    $('#emquadra').replaceChildren(...(emQuadra.length ? emQuadra.map((r) => {
      const resta = minNoDia(r.fim, hoje) - agoraMin;
      return linha(r,
        h('button', { class: 'btn claro sm', type: 'button', onclick: (e) => fazer(e.currentTarget, 'POST', `/api/equipe/reservas/${r.id}/checkout`) }, ico('logout', 'ico p'), 'Check-out'),
        { nota: resta > 0 ? ` · termina em ${resta} min` : ` · passou ${-resta} min do horário`, classe: resta <= 0 ? 'atrasado' : '' });
    }) : [h('p', { class: 'vazio-hoje' }, 'Nenhuma quadra em uso agora.')]));
  }

  /** Executa uma ação na API, mostra o resultado e atualiza a tela. */
  async function fazer(btn, metodo, url, corpo) {
    const { ok, j } = await ocupado(btn, () => api(metodo, url, corpo));
    toast(j.mensagem || (ok ? 'Feito.' : 'Não foi possível concluir.'), ok ? 'ok' : 'erro');
    if (ok) { await atualizarTudo(); if ($('#dlg-det').open && j.reserva) desenharDetalhe(j.reserva); }
    return ok;
  }

  /* =====================================================================
     Detalhe da reserva: ações e ocorrências
     ===================================================================== */
  let detalheAtual = null;
  async function abrirDetalhe(id) {
    const { ok, j } = await api('GET', `/api/equipe/reservas/${id}`);
    if (!ok) return toast(j.mensagem || 'Não foi possível abrir a reserva.', 'erro');
    desenharDetalhe(j.reserva);
    if (!$('#dlg-det').open) $('#dlg-det').showModal();
  }

  function desenharDetalhe(r) {
    detalheAtual = r;
    $('#det-tit').replaceChildren(r.cliente.nome, ' ', selo(r.status));
    $('#det-sub').textContent = `${r.quadra.nome} · ${dataLonga(r.data)}, ${r.horaInicio}–${r.horaFim} (${duracao(r.duracao)})`;
    const a = r.acoes, base = `/api/equipe/reservas/${r.id}`;
    const botoes = [
      a.checkin && h('button', { class: 'btn', type: 'button', onclick: (e) => fazer(e.currentTarget, 'POST', `${base}/checkin`) }, ico('login', 'ico p'), 'Check-in'),
      a.checkout && h('button', { class: 'btn', type: 'button', onclick: (e) => fazer(e.currentTarget, 'POST', `${base}/checkout`) }, ico('logout', 'ico p'), 'Check-out'),
      a.confirmar && h('button', { class: 'btn claro', type: 'button', onclick: (e) => fazer(e.currentTarget, 'PATCH', base, { status: 'confirmada' }) }, ico('check', 'ico p'), 'Confirmar'),
      a.alterar && h('button', { class: 'btn claro', type: 'button', onclick: () => { $('#dlg-det').close(); abrirReserva(r); } }, ico('edit', 'ico p'), 'Alterar'),
      a.naoCompareceu && h('button', { class: 'btn claro', type: 'button', onclick: (e) => marcarFalta(e.currentTarget, r) }, ico('x', 'ico p'), 'Não compareceu'),
      a.cancelar && h('button', { class: 'btn texto-perigo', type: 'button', onclick: () => cancelar(r) }, ico('trash', 'ico p'), 'Cancelar reserva'),
    ].filter(Boolean);
    $('#det-acoes').replaceChildren(...(botoes.length ? botoes : [h('span', { class: 'dica' }, 'Nenhuma ação disponível para esta reserva.')]));

    const linhas = [
      ['Telefone', telefone(r.cliente.telefone)], ['E-mail', r.cliente.email], ['Modalidade', r.modalidade.nome],
      ['Valor', `${moeda(r.valorTotal)} · pagamento na arena`],
      ['Origem', r.origem === 'balcao' ? `Balcão${r.criadoPor ? ` (por ${r.criadoPor})` : ''}` : 'Online, pelo atleta'],
      ['Check-in', dataHora(r.checkinEm)], ['Check-out', dataHora(r.checkoutEm)],
      r.motivoCancelamento && ['Cancelamento', r.motivoCancelamento],
    ].filter(Boolean);
    $('#det-lista').replaceChildren(...linhas.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));

    $('#det-ocorrencias').replaceChildren(...(r.ocorrencias.length
      ? r.ocorrencias.map((o) => h('div', { class: 'ocorrencia' },
        h('b', {}, o.tipoRotulo), h('p', {}, o.descricao), h('small', {}, `${dataHora(o.registradaEm)}${o.funcionario ? ` · ${o.funcionario}` : ''}`)))
      : [h('p', { class: 'dica' }, 'Nenhuma ocorrência registrada.')]));
    $('#nova-ocorrencia').hidden = !a.ocorrencia;
    limparErros($('#nova-ocorrencia'));
  }

  $('#salvar-ocorrencia').addEventListener('click', async (e) => {
    const box = $('#nova-ocorrencia');
    limparErros(box);
    const { ok, j } = await ocupado(e.currentTarget, () => api('POST', `/api/equipe/reservas/${detalheAtual.id}/ocorrencias`, { tipo: $('#oc-tipo').value, descricao: $('#oc-desc').value }));
    if (!ok) return mostrarErros(box, j);
    $('#oc-tipo').value = ''; $('#oc-desc').value = '';
    toast(j.mensagem);
    desenharDetalhe(j.reserva);
    agenda.recarregar();
  });

  async function marcarFalta(btn, r) {
    const c = await confirmar({ titulo: 'Marcar como não compareceu?', botao: 'Marcar falta', texto: `${r.cliente.nome} não fez check-in. O horário fica registrado como falta.` });
    if (c.ok) fazer(btn, 'PATCH', `/api/equipe/reservas/${r.id}`, { status: 'nao_compareceu' });
  }

  async function cancelar(r) {
    const c = await confirmar({
      titulo: 'Cancelar reserva?', perigo: true, botao: 'Cancelar reserva', motivo: true,
      texto: `${r.cliente.nome} · ${r.quadra.nome}, ${dataLonga(r.data)} ${r.horaInicio}–${r.horaFim}. O cliente vê o cancelamento e o motivo no histórico dele.`,
    });
    if (!c.ok) return;
    const { ok, j } = await api('DELETE', `/api/equipe/reservas/${r.id}`, { motivo: c.motivo });
    toast(j.mensagem || 'Não foi possível cancelar.', ok ? 'ok' : 'erro');
    if (ok) { $('#dlg-det').close(); atualizarTudo(); }
  }

  /* =====================================================================
     Nova / alterar reserva (com busca e cadastro de cliente)
     ===================================================================== */
  const dlgR = $('#dlg-reserva'), formR = $('#f-reserva');
  const est = { editando: null, cliente: null, hora: null, disp: null };
  const quadrasAtivas = () => (agenda.dados?.quadras ?? []).filter((q) => q.ativa);
  const quadraSel = () => quadrasAtivas().find((q) => q.id === Number($('#r-quadra').value));

  function escolherCliente(c) {
    est.cliente = c;
    $('#cliente-busca').hidden = !!c;
    $('#cliente-escolhido').hidden = !c;
    if (!c) return;
    const erro = formR.querySelector('[data-erro=clienteId]');
    if (erro.textContent) { erro.textContent = ''; formR.querySelector('.alerta').hidden = true; }
    const trocar = h('button', { type: 'button', class: 'link-botao', onclick: () => { escolherCliente(null); $('#r-busca').focus(); } }, 'Trocar');
    $('#cliente-escolhido').replaceChildren(h('span', { class: 'avatar-mini' }, iniciais(c.nome)),
      h('div', {}, h('b', {}, c.nome), h('small', {}, `${c.email} · ${telefone(c.telefone)}`)), est.editando ? null : trocar);
  }

  let esperaBusca;
  $('#r-busca').addEventListener('input', (e) => {
    clearTimeout(esperaBusca);
    const q = e.target.value.trim();
    if (q.length < 2) return $('#r-resultados').replaceChildren();
    esperaBusca = setTimeout(async () => {
      const { ok, j } = await api('GET', `/api/equipe/clientes?q=${encodeURIComponent(q)}`);
      if (!ok) return;
      $('#r-resultados').replaceChildren(...(j.clientes.length
        ? j.clientes.map((c) => h('button', { type: 'button', role: 'option', class: 'resultado', onclick: () => { escolherCliente(c); $('#r-resultados').replaceChildren(); } },
          h('b', {}, c.nome), h('small', {}, `${c.email} · ${telefone(c.telefone)}`)))
        : [h('p', { class: 'dica' }, 'Nenhum cliente encontrado. Cadastre um novo abaixo.')]));
    }, 250);
  });

  $('#r-busca').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  $('#abrir-novo-cliente').addEventListener('click', () => {
    const box = $('#novo-cliente');
    box.hidden = !box.hidden;
    if (!box.hidden) { const q = $('#r-busca').value.trim(); if (q && !q.includes('@') && !/\d{4}/.test(q)) $('#nc-nome').value = q; $('#nc-nome').focus(); }
  });
  $('#nc-tel').addEventListener('input', (e) => {
    const d = e.target.value.replace(/\D/g, '').slice(0, 11);
    e.target.value = d.length > 6 ? `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d;
  });
  $('#salvar-cliente').addEventListener('click', async (e) => {
    const box = $('#novo-cliente');
    limparErros(box);
    const { ok, j } = await ocupado(e.currentTarget, () => api('POST', '/api/equipe/clientes', { nome: $('#nc-nome').value, email: $('#nc-email').value, telefone: $('#nc-tel').value }));
    if (!ok) return mostrarErros(box, j);
    toast(j.mensagem);
    box.hidden = true;
    ['#nc-nome', '#nc-email', '#nc-tel', '#r-busca'].forEach((s) => ($(s).value = ''));
    escolherCliente(j.cliente);
  });

  async function abrirReserva(r = null, pre = {}) {
    if (!quadrasAtivas().length) return toast('A arena não tem quadras ativas.', 'erro');
    est.editando = r; est.hora = r?.horaInicio ?? pre.hora ?? null;
    limparErros(formR);
    $('#novo-cliente').hidden = true; $('#r-resultados').replaceChildren(); $('#r-busca').value = '';
    escolherCliente(r ? r.cliente : null);
    $('#dr-tit').textContent = r ? 'Alterar reserva' : 'Nova reserva';
    $('#dr-sub').textContent = r ? 'Mude quadra, data, horário ou duração. O valor é recalculado.' : 'Reserva no balcão em nome do cliente. Ela já entra confirmada.';
    $('#r-salvar').textContent = r ? 'Salvar alterações' : 'Confirmar reserva';

    const qs = quadrasAtivas();
    $('#r-quadra').replaceChildren(...qs.map((q) => h('option', { value: q.id }, `${q.nome} — ${moeda(q.precoHora)}/h`)));
    const qid = r?.quadra.id ?? pre.quadraId;
    $('#r-quadra').value = qs.some((q) => q.id === qid) ? qid : qs[0].id;
    preencherModalidades(r?.modalidade.id);
    $('#r-dur').replaceChildren(...[60, 120, 180, 240].map((d) => h('option', { value: d }, `${d / 60}h`)));
    $('#r-dur').value = [60, 120, 180, 240].includes(r?.duracao) ? r.duracao : 60;
    const hoje = agenda.dados.agora.slice(0, 10);
    $('#r-data').min = hoje; $('#r-data').max = somarDias(hoje, 90);
    $('#r-data').value = r?.data ?? pre.data ?? hoje;
    dlgR.showModal();
    (r || pre.quadraId ? $('#r-busca') : $('#r-busca')).focus();
    await atualizarHorarios();
  }

  function preencherModalidades(pref) {
    const q = quadraSel();
    $('#r-mod').replaceChildren(...(q?.modalidades ?? []).map((m) => h('option', { value: m.id }, m.nome)));
    if (pref && q?.modalidades.some((m) => m.id === pref)) $('#r-mod').value = pref;
  }

  async function atualizarHorarios() {
    const q = quadraSel(), data = $('#r-data').value, box = $('#r-horarios');
    if (!q || !data) { box.replaceChildren(h('p', { class: 'sem-horario' }, 'Escolha a quadra e a data.')); est.disp = null; return resumoR(); }
    const p = new URLSearchParams({ data });
    if (est.editando) p.set('ignorarReserva', est.editando.id);
    const { ok, j } = await api('GET', `/api/quadras/${q.id}/disponibilidade?${p}`);
    if (!ok) { box.replaceChildren(h('p', { class: 'sem-horario' }, j.mensagem || 'Não foi possível consultar os horários.')); est.disp = null; return resumoR(); }
    est.disp = j;
    desenharHorarios();
  }

  function desenharHorarios() {
    const j = est.disp, data = $('#r-data').value, dur = Number($('#r-dur').value), box = $('#r-horarios');
    if (j.fechada) { // dia em que a quadra não fica disponível
      est.hora = null;
      box.replaceChildren(h('p', { class: 'sem-horario fechada', style: 'grid-column:1/-1' }, ico('info', 'ico p'), j.motivoFechada));
      return resumoR();
    }
    const abre = emMin(j.horaAbertura), fecha = j.horaFechamento === '00:00' ? 1440 : emMin(j.horaFechamento);
    const agora = j.agora.slice(0, 10) === data ? emMin(j.agora.slice(11)) : j.agora.slice(0, 10) > data ? Infinity : -1;
    const ocup = j.ocupados.map((o) => ({ ini: minNoDia(o.inicio, data), fim: minNoDia(o.fim, data) }));
    const slots = [];
    for (let s = Math.ceil(abre / 60) * 60; s + dur <= fecha; s += 60) {
      const passou = s + 60 <= agora;          // no balcão vale a hora em andamento
      const livre = !passou && !ocup.some((o) => o.ini < s + dur && o.fim > s);
      const rot = hhmm(s);
      const faixa = faixaDaHora(j, data, s);
      slots.push(h('button', { type: 'button', class: `slot ${faixa ? 'com-faixa' : ''}`, disabled: !livre, 'data-hora': rot,
        title: faixa ? `${faixa.nome}: ${moeda(faixa.precoHora)}/h` : null,
        'aria-label': `${rot}${faixa ? `, ${faixa.nome} ${moeda(faixa.precoHora)} por hora` : ''}${livre ? '' : passou ? ', horário passado' : ', ocupado'}`,
        onclick: () => { est.hora = rot; desenharHorarios(); } }, rot, faixa && h('small', {}, faixa.nome)));
    }
    if (est.hora && !slots.some((b) => !b.disabled && b.dataset.hora === est.hora)) est.hora = null;
    slots.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.hora === est.hora)));
    box.replaceChildren(...(slots.some((b) => !b.disabled) ? slots
      : [h('p', { class: 'sem-horario', style: 'grid-column:1/-1' }, 'Nenhum horário livre nesta data para essa duração.')]));
    resumoR();
  }

  function resumoR() {
    const q = quadraSel(), dur = Number($('#r-dur').value), data = $('#r-data').value;
    $('#r-resumo').hidden = !(q && est.hora && data);
    if ($('#r-resumo').hidden) return;
    $('#r-quando').textContent = `${dataLonga(data, agenda.dados.agora.slice(0, 10))} · ${est.hora} – ${hhmm(emMin(est.hora) + dur)} (${duracao(dur)})`;
    $('#r-total').textContent = moeda(valorReserva(q, data, emMin(est.hora), dur));
  }

  $('#r-quadra').addEventListener('change', () => { preencherModalidades(Number($('#r-mod').value)); est.hora = null; atualizarHorarios(); });
  $('#r-data').addEventListener('change', atualizarHorarios);
  $('#r-dur').addEventListener('change', () => est.disp && desenharHorarios());

  formR.addEventListener('submit', async (e) => {
    e.preventDefault();
    limparErros(formR);
    if (!est.cliente) return mostrarErros(formR, { mensagem: 'Selecione o cliente.', erros: { clienteId: 'Busque o cliente ou cadastre um novo.' } });
    if (!est.hora) return mostrarErros(formR, { mensagem: 'Escolha um horário livre.', erros: { horaInicio: 'Selecione o horário de início.' } });
    const corpo = {
      quadraId: Number($('#r-quadra').value), modalidadeId: Number($('#r-mod').value),
      data: $('#r-data').value, horaInicio: est.hora, duracao: Number($('#r-dur').value),
    };
    const r = est.editando;
    if (!r) corpo.clienteId = est.cliente.id;
    const res = await ocupado($('#r-salvar'), () => api(r ? 'PATCH' : 'POST', r ? `/api/equipe/reservas/${r.id}` : '/api/equipe/reservas', corpo));
    if (!res.ok) { mostrarErros(formR, res.j); if (res.status === 409) await atualizarHorarios(); return; }
    dlgR.close();
    toast(res.j.mensagem);
    await atualizarTudo();
    abrirDetalhe(res.j.reserva.id);
  });
  dlgR.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => dlgR.close()));
  $('#nova').addEventListener('click', () => abrirReserva());

  /* =====================================================================
     Bloqueio de horários
     ===================================================================== */
  const dlgB = $('#dlg-bloq'), formB = $('#f-bloq');
  function horasDaQuadra() {
    const q = (agenda.dados?.quadras ?? []).find((x) => x.id === Number($('#b-quadra').value));
    if (!q) return;
    const abre = Math.ceil(emMin(q.horaAbertura) / 60), fecha = Math.floor(fechaMin(q) / 60);
    const ini = $('#b-ini').value, fim = $('#b-fim').value;
    $('#b-ini').replaceChildren(...Array.from({ length: fecha - abre }, (_, i) => h('option', { value: hhmm((abre + i) * 60) }, hhmm((abre + i) * 60))));
    $('#b-fim').replaceChildren(...Array.from({ length: fecha - abre }, (_, i) => { const m = (abre + i + 1) * 60; return h('option', { value: hhmm(m) }, m === 1440 ? '24:00' : hhmm(m)); }));
    if ([...$('#b-ini').options].some((o) => o.value === ini)) $('#b-ini').value = ini;
    if ([...$('#b-fim').options].some((o) => o.value === fim)) $('#b-fim').value = fim;
    else $('#b-fim').selectedIndex = Math.min($('#b-ini').selectedIndex + 1, $('#b-fim').options.length - 1);
  }
  function abrirBloqueio() {
    const qs = agenda.dados?.quadras ?? [];
    if (!qs.length) return toast('A arena não tem quadras.', 'erro');
    limparErros(formB); formB.reset();
    $('#b-quadra').replaceChildren(...qs.map((q) => h('option', { value: q.id }, q.nome)));
    const hoje = agenda.dados.agora.slice(0, 10);
    $('#b-data').min = hoje; $('#b-data').value = hoje;
    horasDaQuadra();
    dlgB.showModal();
  }
  $('#b-quadra').addEventListener('change', horasDaQuadra);
  $('#b-ini').addEventListener('change', () => { if ($('#b-fim').selectedIndex < $('#b-ini').selectedIndex) $('#b-fim').selectedIndex = $('#b-ini').selectedIndex; });
  formB.addEventListener('submit', async (e) => {
    e.preventDefault();
    limparErros(formB);
    const corpo = Object.fromEntries(new FormData(formB));
    const { ok, j } = await ocupado($('#b-salvar'), () => api('POST', '/api/equipe/bloqueios', corpo));
    if (!ok) return mostrarErros(formB, j);
    dlgB.close();
    toast(j.mensagem);
    agenda.abrirDia(corpo.data);
  });
  dlgB.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => dlgB.close()));
  $('#bloquear').addEventListener('click', abrirBloqueio);

  async function removerBloqueio(b, dados) {
    const q = dados.quadras.find((x) => x.id === b.quadraId);
    const c = await confirmar({
      titulo: 'Remover bloqueio?', botao: 'Remover bloqueio',
      texto: `${q?.nome ?? ''} · ${dataCurta(b.inicio.slice(0, 10))}, ${b.inicio.slice(11)}–${b.fim.slice(11)}${b.descricao ? ` (${b.descricao})` : ''}. O horário volta a ficar disponível para reservas.`,
    });
    if (!c.ok) return;
    const { ok, j } = await api('DELETE', `/api/equipe/bloqueios/${b.id}`);
    toast(j.mensagem || 'Não foi possível remover.', ok ? 'ok' : 'erro');
    if (ok) agenda.recarregar();
  }

  carregarHoje();
  if ($('#checkins')) setInterval(carregarHoje, 60000); // atrasos e "termina em" se atualizam sozinhos
})();
