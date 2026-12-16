(async () => {
  const { h, ico, api, moeda, toast, limparErros, mostrarErros, ocupado, confirmar, iniciar, DIAS_CURTOS, textoDias } = window.Arena;
  const ORDEM_DIAS = [1, 2, 3, 4, 5, 6, 0]; // segunda primeiro
  const hh = (t) => (t === '00:00' ? '24h' : `${Number(t.slice(0, 2))}h`);
  if (!(await iniciar({ perfil: 'administrador', pagina: 'quadras' }))) return;

  const $ = (s) => document.querySelector(s);
  const lista = $('#lista'), dlg = $('#dlg-quadra'), form = $('#f-quadra');
  const estado = { status: 'todas', q: '', quadras: [], modalidades: [], editando: null };

  /* ---------- Carregar ---------- */
  async function carregarModalidades() {
    const { ok, j } = await api('GET', '/api/modalidades');
    if (ok) estado.modalidades = j.modalidades;
  }
  async function carregar() {
    lista.setAttribute('aria-busy', 'true');
    const p = new URLSearchParams({ status: estado.status });
    if (estado.q) p.set('q', estado.q);
    const { ok, j } = await api('GET', `/api/quadras?${p}`);
    lista.removeAttribute('aria-busy');
    if (!ok) return toast(j.mensagem || 'Não foi possível carregar as quadras.', 'erro');
    estado.quadras = j.quadras;
    desenhar();
  }

  /* ---------- Listagem ---------- */
  function cartao(q) {
    const editar = h('button', { class: 'icone', type: 'button', title: 'Editar', 'aria-label': `Editar ${q.nome}`, onclick: () => abrir(q) }, ico('edit', 'ico p'));
    const alternar = h('button', { class: 'btn claro sm', type: 'button', onclick: () => alternarStatus(q) },
      ico('power', 'ico p'), q.ativa ? 'Desativar' : 'Reativar');
    const remover = h('button', { class: 'icone perigo', type: 'button', title: 'Remover', 'aria-label': `Remover ${q.nome}`, onclick: () => remover_(q) }, ico('trash', 'ico p'));
    const fecha = q.horaFechamento === '00:00' ? '24:00' : q.horaFechamento;

    return h('article', { class: `qcard ${q.ativa ? '' : 'inativa'}` },
      h('div', {},
        h('p', { class: 'qmods' }, q.modalidades.map((m) => m.nome).join(' · ')),
        h('h3', { class: 'qnome' }, q.nome)),
      q.descricao && h('p', { class: 'qdesc' }, q.descricao),
      q.diasSemana.length < 7 && q.avisoIndisponivel && h('p', { class: 'qaviso' }, ico('info', 'ico p'), q.avisoIndisponivel),
      q.precos.length > 0 && h('ul', { class: 'qfaixas', 'aria-label': 'Preços por horário' }, q.precos.map((f) => h('li', {},
        h('b', {}, f.nome), ` ${moeda(f.precoHora)}/h · ${textoDias(f.dias)}, ${hh(f.horaInicio)}–${hh(f.horaFim)}`))),
      h('p', { class: 'qinfo' },
        h('span', {}, ico('money'), `${moeda(q.precoHora)}/h`),
        h('span', {}, ico('clock'), `${q.horaAbertura} – ${fecha}`),
        q.diasSemana.length < 7 && h('span', { class: 'qdias', title: q.avisoIndisponivel || '' }, ico('cal'), textoDias(q.diasSemana)),
        q.reservasFuturas > 0 && h('span', { class: 'qreservas' }, ico('cal'), `${q.reservasFuturas} reserva${q.reservasFuturas > 1 ? 's' : ''} futura${q.reservasFuturas > 1 ? 's' : ''}`)),
      h('div', { class: 'qrodape' },
        h('span', { class: `selo ${q.ativa ? 'verde' : 'cinza'}` }, q.ativa ? 'Disponível' : 'Desativada'),
        editar, alternar, remover));
  }

  function desenhar() {
    const n = estado.quadras.length;
    $('#contagem').textContent = `${n} quadra${n === 1 ? '' : 's'}`;
    if (!n) {
      const filtrando = estado.q || estado.status !== 'todas';
      lista.replaceChildren(h('div', { class: 'vazio', style: 'grid-column:1/-1' },
        ico('court'),
        h('b', {}, filtrando ? 'Nenhuma quadra encontrada' : 'Nenhuma quadra cadastrada'),
        h('span', {}, filtrando ? 'Ajuste a busca ou o filtro.' : 'Cadastre a primeira quadra para liberar as reservas dos atletas.'),
        !filtrando && h('button', { class: 'btn terra', type: 'button', onclick: () => abrir() }, ico('plus', 'ico p'), 'Nova quadra')));
      return;
    }
    lista.replaceChildren(...estado.quadras.map(cartao));
  }

  /* ---------- Formulário (cadastrar / editar) ---------- */
  function desenharModalidades(marcadas) {
    $('#q-mods').replaceChildren(...estado.modalidades.map((m) =>
      h('label', { class: 'chip' },
        h('input', { type: 'checkbox', name: 'modalidades', value: m.id, checked: marcadas.has(m.id) }),
        h('span', {}, m.nome))));
  }
  const marcadas = () => new Set([...form.querySelectorAll('[name=modalidades]:checked')].map((c) => Number(c.value)));

  /* ---------- Dias disponíveis ---------- */
  const chipsDias = (nome, marcados, rotulo) => ORDEM_DIAS.map((d) => h('label', { class: 'chip' },
    h('input', { type: 'checkbox', name: nome, value: d, checked: marcados.includes(d), 'aria-label': rotulo ? `${rotulo}: ${DIAS_CURTOS[d]}` : null }),
    h('span', {}, DIAS_CURTOS[d])));
  const diasMarcados = (raiz, nome) => [...raiz.querySelectorAll(`[name="${nome}"]:checked`)].map((c) => Number(c.value));

  /* ---------- Preços por horário (faixas) ---------- */
  let seqFaixa = 0;
  const opcoesHora = (sel, valor, fim) => {
    const abre = Number($('#q-abre').value.slice(0, 2)) || 0;
    const fechaTxt = $('#q-fecha').value || '22:00';
    const fecha = fechaTxt === '00:00' ? 24 : Number(fechaTxt.slice(0, 2));
    const horas = [];
    for (let x = fim ? abre + 1 : abre; x <= (fim ? fecha : fecha - 1); x++) horas.push(x);
    if (!horas.length) horas.push(abre);
    const v = (x) => (x === 24 ? '00:00' : `${String(x).padStart(2, '0')}:00`);
    sel.replaceChildren(...horas.map((x) => h('option', { value: v(x) }, x === 24 ? '24:00' : v(x))));
    if (valor && horas.some((x) => v(x) === valor)) sel.value = valor;
    else sel.selectedIndex = fim ? sel.options.length - 1 : 0;
  };
  function linhaFaixa(f = {}) {
    const id = ++seqFaixa;
    const nome = h('input', { class: 'ctl', maxlength: 40, placeholder: 'Ex.: Happy hour', value: f.nome ?? '', 'aria-label': 'Nome da faixa' });
    const preco = h('input', { class: 'ctl', inputmode: 'decimal', placeholder: '90,00', value: f.precoHora ? f.precoHora.toFixed(2).replace('.', ',') : '', 'aria-label': 'Preço por hora na faixa' });
    const ini = h('select', { class: 'ctl', 'aria-label': 'Início da faixa' }), fim = h('select', { class: 'ctl', 'aria-label': 'Fim da faixa' });
    opcoesHora(ini, f.horaInicio, false); opcoesHora(fim, f.horaFim, true);
    const quadraDias = diasMarcados(form, 'q-dias');
    const linha = h('div', { class: 'faixa', 'data-faixa': id },
      h('div', { class: 'faixa-topo' },
        h('label', { class: 'faixa-campo nome' }, h('small', {}, 'Nome'), nome),
        h('label', { class: 'faixa-campo' }, h('small', {}, 'Preço por hora'), h('div', { class: 'prefixo' }, h('span', {}, 'R$'), preco)),
        h('button', { class: 'icone perigo', type: 'button', title: 'Remover faixa', 'aria-label': 'Remover faixa de preço', onclick: () => linha.remove() }, ico('trash', 'ico p'))),
      h('div', { class: 'faixa-linha' },
        h('div', { class: 'chips mini', role: 'group', 'aria-label': 'Dias da faixa' }, chipsDias(`fd-${id}`, f.dias ?? quadraDias, 'Dia da faixa')),
        h('div', { class: 'faixa-horas' }, h('small', {}, 'das'), ini, h('small', {}, 'às'), fim)));
    linha.ler = () => ({ nome: nome.value, precoHora: preco.value, dias: diasMarcados(linha, `fd-${id}`), horaInicio: ini.value, horaFim: fim.value });
    linha.atualizarHoras = () => { opcoesHora(ini, ini.value, false); opcoesHora(fim, fim.value, true); };
    return linha;
  }
  $('#q-add-faixa').addEventListener('click', () => {
    const l = linhaFaixa();
    $('#q-faixas').append(l);
    l.querySelector('input').focus();
  });
  for (const id of ['#q-abre', '#q-fecha']) $(id).addEventListener('change', () => $('#q-faixas').querySelectorAll('.faixa').forEach((l) => l.atualizarHoras()));

  function abrir(q = null) {
    estado.editando = q;
    limparErros(form);
    form.reset();
    $('#dq-tit').textContent = q ? 'Editar quadra' : 'Nova quadra';
    $('#q-salvar').textContent = q ? 'Salvar alterações' : 'Cadastrar quadra';
    $('#q-nome').value = q?.nome ?? '';
    $('#q-preco').value = q ? q.precoHora.toFixed(2).replace('.', ',') : '';
    $('#q-abre').value = q?.horaAbertura ?? '08:00';
    $('#q-fecha').value = q?.horaFechamento ?? '22:00';
    $('#q-desc').value = q?.descricao ?? '';
    $('#q-ativa').checked = q ? q.ativa : true;
    desenharModalidades(new Set(q?.modalidades.map((m) => m.id) ?? []));
    $('#q-dias').replaceChildren(...chipsDias('q-dias', q?.diasSemana ?? [0, 1, 2, 3, 4, 5, 6]));
    $('#q-aviso').value = q?.avisoIndisponivel ?? '';
    $('#q-faixas').replaceChildren(...(q?.precos ?? []).map(linhaFaixa));
    dlg.showModal();
    $('#q-nome').focus();
  }

  $('#q-add-mod').addEventListener('click', async () => {
    const input = $('#q-nova-mod');
    const nome = input.value.trim();
    if (!nome) return input.focus();
    const atuais = marcadas();
    const { ok, j } = await api('POST', '/api/modalidades', { nome });
    if (!ok) return toast(j.erros?.nome || j.mensagem, 'erro');
    if (!estado.modalidades.some((m) => m.id === j.modalidade.id))
      estado.modalidades = [...estado.modalidades, j.modalidade].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    atuais.add(j.modalidade.id);
    desenharModalidades(atuais);
    input.value = '';
  });
  $('#q-nova-mod').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#q-add-mod').click(); } });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    limparErros(form);
    const corpo = {
      nome: $('#q-nome').value, precoHora: $('#q-preco').value, descricao: $('#q-desc').value,
      horaAbertura: $('#q-abre').value, horaFechamento: $('#q-fecha').value,
      modalidades: [...marcadas()], ativa: $('#q-ativa').checked,
      diasSemana: diasMarcados(form, 'q-dias'), avisoIndisponivel: $('#q-aviso').value,
      precos: [...$('#q-faixas').querySelectorAll('.faixa')].map((l) => l.ler()),
    };
    const q = estado.editando;
    const { ok, j } = await ocupado($('#q-salvar'), () => api(q ? 'PUT' : 'POST', q ? `/api/quadras/${q.id}` : '/api/quadras', corpo));
    if (!ok) return mostrarErros(form, j);
    dlg.close();
    toast(j.mensagem);
    carregar();
  });
  dlg.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => dlg.close()));

  /* ---------- Desativar / reativar / remover ---------- */
  async function alternarStatus(q) {
    if (q.ativa) {
      const aviso = q.reservasFuturas
        ? `Ela sai da lista de reservas dos atletas. As ${q.reservasFuturas} reserva(s) futura(s) já feitas continuam valendo.`
        : 'Ela sai da lista de reservas dos atletas. Você pode reativá-la quando quiser.';
      if (!(await confirmar({ titulo: `Desativar ${q.nome}?`, texto: aviso, botao: 'Desativar' })).ok) return;
    }
    const { ok, j } = await api('PATCH', `/api/quadras/${q.id}/status`, { ativa: !q.ativa });
    toast(j.mensagem || 'Não foi possível alterar a quadra.', ok ? 'ok' : 'erro');
    if (ok) carregar();
  }

  async function remover_(q) {
    const r = await confirmar({
      titulo: `Remover ${q.nome}?`, perigo: true, botao: 'Remover quadra',
      texto: 'A quadra será apagada definitivamente. Quadras que já têm reservas não podem ser removidas, apenas desativadas.',
    });
    if (!r.ok) return;
    const { ok, j } = await api('DELETE', `/api/quadras/${q.id}`);
    if (!ok) return toast(j.mensagem || 'Não foi possível remover a quadra.', 'erro');
    toast('Quadra removida.');
    carregar();
  }

  /* ---------- Filtros ---------- */
  document.querySelectorAll('.filtro button').forEach((b) => b.addEventListener('click', () => {
    estado.status = b.dataset.status;
    document.querySelectorAll('.filtro button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    carregar();
  }));
  let espera;
  $('#busca').addEventListener('input', (e) => {
    clearTimeout(espera);
    espera = setTimeout(() => { estado.q = e.target.value.trim(); carregar(); }, 250);
  });
  $('#nova').addEventListener('click', () => abrir());

  await carregarModalidades();
  carregar();
})();
