/* Funcionários da arena: convidar por e-mail, listar, ativar/inativar e cancelar convite. */
(async () => {
  const { h, ico, api, toast, limparErros, mostrarErros, ocupado, confirmar, iniciar } = window.Arena;
  if (!(await iniciar({ perfil: 'administrador', pagina: 'funcionarios' }))) return;

  const $ = (s) => document.querySelector(s);
  const dlg = $('#dlg-novo'), form = $('#f-novo');
  const estado = { lista: [], status: 'todos', q: '' };
  const link = `${location.origin}/cadastro#funcionario`;
  $('#link-cadastro').textContent = link;

  const SITUACAO = { ativo: ['verde', 'Ativo'], inativo: ['cinza', 'Inativo'], pendente: ['terra', 'Aguardando cadastro'] };
  const data = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—');
  const telefone = (t) => (t && t.length >= 10 ? `(${t.slice(0, 2)}) ${t.slice(2, -4)}-${t.slice(-4)}` : '—');

  async function carregar() {
    const { ok, j } = await api('GET', '/api/admin/funcionarios');
    $('#lista').removeAttribute('aria-busy');
    if (!ok) return toast(j.mensagem || 'Não foi possível carregar os funcionários.', 'erro');
    estado.lista = j.funcionarios;
    desenhar();
  }

  function acoes(f) {
    const editar = h('button', { class: 'icone', type: 'button', title: 'Editar', 'aria-label': `Editar ${f.nome || f.email}`, onclick: () => abrirEdicao(f) }, ico('edit', 'ico p'));
    const principal = f.tipo === 'convite'
      ? h('button', { class: 'btn texto-perigo sm', type: 'button', onclick: () => cancelarConvite(f) }, ico('x', 'ico p'), 'Cancelar convite')
      : f.status === 'ativo'
        ? h('button', { class: 'btn claro sm', type: 'button', onclick: () => alternar(f) }, ico('power', 'ico p'), 'Inativar')
        : h('button', { class: 'btn sm', type: 'button', onclick: () => alternar(f) }, ico('check', 'ico p'), 'Ativar');
    return h('div', { class: 'acoes-linha' }, editar, principal);
  }

  function desenhar() {
    const q = estado.q.toLowerCase();
    const itens = estado.lista.filter((f) => (estado.status === 'todos' || f.status === estado.status)
      && (!q || f.email.toLowerCase().includes(q) || (f.nome || '').toLowerCase().includes(q)));
    const n = itens.length;
    $('#contagem').textContent = `${n} ${n === 1 ? 'registro' : 'registros'}`;

    if (!n) {
      const filtrando = q || estado.status !== 'todos';
      $('#lista').replaceChildren(h('div', { class: 'vazio' }, ico('users'),
        h('b', {}, filtrando ? 'Ninguém encontrado' : 'Nenhum funcionário ainda'),
        h('span', {}, filtrando ? 'Ajuste a busca ou o filtro.' : 'Convide o primeiro funcionário pelo e-mail.'),
        !filtrando && h('button', { class: 'btn terra', type: 'button', onclick: abrir }, ico('plus', 'ico p'), 'Novo funcionário')));
      return;
    }
    $('#lista').replaceChildren(h('div', { class: 'envolve-tabela' }, h('table', { class: 'tabela' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Funcionário'), h('th', { class: 'opc' }, 'Telefone'), h('th', {}, 'Situação'),
        h('th', { class: 'opc' }, 'Desde'), h('th', { class: 'num' }, 'Ações'))),
      h('tbody', {}, itens.map((f) => h('tr', { class: f.status === 'inativo' ? 'apagado' : null },
        h('td', {}, f.nome ? h('b', { class: 'nome' }, f.nome) : h('span', { class: 'aguardando' }, 'Aguardando cadastro'), h('small', {}, f.email)),
        h('td', { class: 'opc' }, telefone(f.telefone)),
        h('td', {}, h('span', { class: `selo ${SITUACAO[f.status][0]}` }, SITUACAO[f.status][1])),
        h('td', { class: 'opc' }, f.tipo === 'convite' ? `Convidado em ${data(f.convidadoEm)}` : `Cadastrado em ${data(f.cadastradoEm)}`),
        h('td', { class: 'num' }, acoes(f))))))));
  }

  /* ---------- Ações ---------- */
  async function alternar(f) {
    if (f.status === 'ativo') {
      const c = await confirmar({
        titulo: `Inativar ${f.nome}?`, botao: 'Inativar',
        texto: 'Ele deixa de conseguir entrar no sistema, inclusive se estiver conectado agora. Você pode ativar de novo quando quiser.',
      });
      if (!c.ok) return;
    }
    const { ok, j } = await api('PATCH', `/api/admin/funcionarios/${f.id}/status`, { ativo: f.status !== 'ativo' });
    toast(j.mensagem || 'Não foi possível alterar o funcionário.', ok ? 'ok' : 'erro');
    if (ok) carregar();
  }

  async function cancelarConvite(f) {
    const c = await confirmar({
      titulo: 'Cancelar convite?', perigo: true, botao: 'Cancelar convite',
      texto: `${f.email} não vai mais conseguir se cadastrar como funcionário da sua arena.`,
    });
    if (!c.ok) return;
    const { ok, j } = await api('DELETE', `/api/admin/convites/${f.id}`);
    toast(ok ? 'Convite cancelado.' : j.mensagem || 'Não foi possível cancelar o convite.', ok ? 'ok' : 'erro');
    if (ok) carregar();
  }

  /* ---------- Novo funcionário ---------- */
  function abrir() {
    limparErros(form);
    form.reset();
    dlg.showModal();
    $('#n-email').focus();
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    limparErros(form);
    const { ok, j } = await ocupado($('#n-salvar'), () => api('POST', '/api/admin/funcionarios', { email: $('#n-email').value }));
    if (!ok) return mostrarErros(form, j);
    dlg.close();
    toast(j.mensagem);
    carregar();
  });
  dlg.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  $('#novo').addEventListener('click', abrir);

  $('#copiar').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); toast('Link copiado.'); }
    catch { toast('Não foi possível copiar. Selecione o link e copie manualmente.', 'erro'); }
  });

  /* ---------- Editar funcionário / convite ---------- */
  const dlgE = $('#dlg-editar'), formE = $('#f-editar');
  let editando = null;
  const mascara = (v) => { const d = v.replace(/\D/g, '').slice(0, 11); return d.length > 6 ? `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d; };
  $('#de-tel').addEventListener('input', (e) => { e.target.value = mascara(e.target.value); });

  function abrirEdicao(f) {
    editando = f;
    limparErros(formE);
    const conta = f.tipo === 'conta';
    $('#de-tit').textContent = conta ? 'Editar funcionário' : 'Corrigir e-mail do convite';
    $('#de-sub').textContent = conta ? 'Atualize os dados de contato. A senha continua a mesma.' : 'O funcionário ainda não se cadastrou. Corrija o e-mail se ele foi digitado errado.';
    $('#de-campo-nome').hidden = !conta;
    $('#de-campo-tel').hidden = !conta;
    $('#de-nome').value = f.nome ?? '';
    $('#de-email').value = f.email;
    $('#de-tel').value = mascara(f.telefone ?? '');
    $('#de-dica-email').textContent = conta ? 'É com este e-mail que o funcionário entra no sistema.' : '';
    dlgE.showModal();
    (conta ? $('#de-nome') : $('#de-email')).focus();
  }
  formE.addEventListener('submit', async (e) => {
    e.preventDefault();
    limparErros(formE);
    const f = editando, conta = f.tipo === 'conta';
    const corpo = conta ? { nome: $('#de-nome').value, email: $('#de-email').value, telefone: $('#de-tel').value } : { email: $('#de-email').value };
    const { ok, j } = await ocupado($('#de-salvar'), () => api('PUT', conta ? `/api/admin/funcionarios/${f.id}` : `/api/admin/convites/${f.id}`, corpo));
    if (!ok) return mostrarErros(formE, j);
    dlgE.close();
    toast(j.mensagem);
    carregar();
  });
  dlgE.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => dlgE.close()));

  /* ---------- Filtros ---------- */
  document.querySelectorAll('.filtro button').forEach((b) => b.addEventListener('click', () => {
    estado.status = b.dataset.status;
    document.querySelectorAll('.filtro button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    desenhar();
  }));
  $('#busca').addEventListener('input', (e) => { estado.q = e.target.value.trim(); desenhar(); });

  carregar();
})();
