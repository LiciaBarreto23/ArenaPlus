/* US17 — Dashboard administrativo: aluguéis, valores movimentados, modalidades, horários de pico e cancelamentos. */
(async () => {
  const { h, ico, api, moeda, toast, iniciar } = window.Arena;
  if (!(await iniciar({ perfil: 'administrador', pagina: 'dashboard' }))) return;

  const $ = (s) => document.querySelector(s);
  const num = (n) => Number(n).toLocaleString('pt-BR');
  const moedaCurta = (v) => (v >= 10000 ? `R$ ${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : moeda(v).replace(/,00$/, ''));
  const dataBr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const semana = (d) => SEM[new Date(`${d}T12:00:00Z`).getUTCDay()];
  const alugueis = (n) => `${num(n)} ${n === 1 ? 'aluguel' : 'aluguéis'}`;
  /** Passo "redondo" para as linhas de grade (1, 2, 5, 10, 20, 50…), com cerca de 4 linhas. */
  const passoBonito = (max) => { if (max <= 4) return 1; const bruto = max / 4, mag = 10 ** Math.floor(Math.log10(bruto)), f = bruto / mag; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag; };

  /* ---------- Tooltip (hover e foco) ---------- */
  const tip = $('#tip');
  const mostrarDica = (el) => {
    tip.replaceChildren(...el.dataset.dica.split('\n').map((l, i) => (i ? h('span', {}, l) : h('b', {}, l))));
    tip.hidden = false;
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(window.innerWidth - t.width - 8, Math.max(8, r.left + r.width / 2 - t.width / 2))}px`;
    tip.style.top = `${Math.max(8, r.top - t.height - 8)}px`;
  };
  document.addEventListener('mouseover', (e) => { const el = e.target.closest('[data-dica]'); if (el) mostrarDica(el); else tip.hidden = true; });
  document.addEventListener('focusin', (e) => { const el = e.target.closest('[data-dica]'); if (el) mostrarDica(el); });
  document.addEventListener('focusout', () => { tip.hidden = true; });
  window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

  /* ---------- Variação em relação ao período anterior ---------- */
  function delta(el, atual, anterior, { tipo = 'pct', melhorMenor = false } = {}) {
    let v, txt;
    if (tipo === 'pct') {
      if (!anterior) { el.textContent = atual ? 'novo' : ''; el.className = 'delta neutro'; el.title = ''; return; }
      v = ((atual - anterior) / anterior) * 100; txt = `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')}%`;
    } else if (tipo === 'pp') { v = atual - anterior; txt = `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')} p.p.`; }
    else { v = atual - anterior; txt = `${v > 0 ? '+' : ''}${num(v)}`; }
    const bom = v === 0 ? null : (v > 0) !== melhorMenor;
    el.className = `delta ${bom === null ? 'neutro' : bom ? 'bom' : 'ruim'}`;
    el.replaceChildren(v === 0 ? '' : h('span', { 'aria-hidden': 'true' }, v > 0 ? '▲ ' : '▼ '), txt);
    el.title = 'Comparado ao período anterior de mesmo tamanho';
  }

  /* ---------- Gráfico de colunas (uma série) ---------- */
  function colunas(box, itens, { rotulo, valor, dica }) {
    const max = Math.max(1, ...itens.map(valor));
    const maiorValor = Math.max(...itens.map(valor));
    const ehDestaque = (it) => maiorValor > 0 && valor(it) === maiorValor; // empates: todos destacados
    // Rótulos do eixo X espaçados conforme a largura disponível (evita sobreposição no celular).
    const largura = box.clientWidth || 600;
    const rotuloACada = Math.max(1, Math.ceil(itens.length / Math.max(1, Math.floor((largura - 56) / 46))));
    const passo = passoBonito(max);
    const topo = Math.ceil(max / passo) * passo;
    const linhas = [];
    for (let v = topo; v >= 0; v -= passo) linhas.push(h('div', { class: 'grade-linha', style: `bottom:${(v / topo) * 100}%` }, h('span', {}, box.dataset.moeda ? moedaCurta(v) : num(v))));
    box.replaceChildren(
      h('div', { class: 'area-plot' }, linhas,
        h('div', { class: 'colunas' }, itens.map((it, i) => h('div', {
          class: `coluna ${ehDestaque(it) ? 'pico' : ''}`, tabindex: valor(it) ? 0 : -1, 'data-dica': dica(it),
          'aria-label': dica(it).replace('\n', ': '),
        }, h('span', { class: 'coluna-barra', style: `height:${(valor(it) / topo) * 100}%` }),
        ehDestaque(it) && h('span', { class: 'rotulo-pico', style: `bottom:${(valor(it) / topo) * 100}%` }, box.dataset.moeda ? moedaCurta(valor(it)) : num(valor(it))))))),
      h('div', { class: 'eixo-x' }, itens.map((it, i) => h('span', {}, i % rotuloACada === 0 ? rotulo(it) : ''))));
  }

  function tabela(box, cab, linhas) {
    box.replaceChildren(h('table', { class: 'tabela tabela-mini' },
      h('thead', {}, h('tr', {}, cab.map((c, i) => h('th', { class: i ? 'num' : null }, c)))),
      h('tbody', {}, linhas.map((l) => h('tr', {}, l.map((c, i) => h('td', { class: i ? 'num' : null }, c)))))));
  }

  /* ---------- Barras horizontais ---------- */
  function barrasH(box, itens, { nome, valor, texto, sub, vazio }) {
    if (!itens.length) { box.replaceChildren(h('p', { class: 'vazio-hoje' }, vazio)); return; }
    const max = Math.max(1, ...itens.map(valor));
    box.replaceChildren(...itens.map((it) => h('div', { class: 'barra-h', tabindex: 0, 'data-dica': `${nome(it)}\n${sub(it)}` },
      h('div', { class: 'barra-h-linha' }, h('span', {}, nome(it)), h('b', {}, texto(it))),
      h('div', { class: 'trilho' }, h('span', { style: `width:${Math.max(valor(it) > 0 ? 2 : 0, (valor(it) / max) * 100)}%` })),
      h('small', {}, sub(it)))));
  }

  /* ---------- Carregar e desenhar ---------- */
  async function carregar() {
    const per = $('#periodo').value || 'mes';
    $('#kpis').setAttribute('aria-busy', 'true');
    const { ok, j } = await api('GET', `/api/admin/dashboard?periodo=${per}`);
    $('#kpis').removeAttribute('aria-busy');
    if (!ok) return toast(j.mensagem || 'Não foi possível carregar o dashboard.', 'erro');
    if (!$('#periodo').options.length) {
      $('#periodo').replaceChildren(...Object.entries(j.periodos).map(([k, v]) => h('option', { value: k }, v)));
      $('#periodo').value = j.periodo.chave;
    }
    const a = j.atual, ant = j.anterior, p = j.periodo;
    $('#periodo-desc').textContent = `${dataBr(p.inicio)} a ${dataBr(p.fim)} · comparado com ${dataBr(p.anterior.inicio)} a ${dataBr(p.anterior.fim)}`;

    $('#k-fat').textContent = moedaCurta(a.faturamento);
    $('#s-fat').textContent = `${moeda(a.realizado)} já realizado`;
    delta($('#d-fat'), a.faturamento, ant.faturamento);
    $('#k-res').textContent = num(a.reservas);
    $('#s-res').textContent = `Ticket médio ${moeda(a.ticketMedio)} · ${a.origem.online} online, ${a.origem.balcao} no balcão`;
    delta($('#d-res'), a.reservas, ant.reservas, { tipo: 'abs' });
    $('#k-ocu').textContent = `${String(a.ocupacao).replace('.', ',')}%`;
    $('#s-ocu').textContent = `${num(a.horasReservadas)} de ${num(a.horasDisponiveis)} horas`;
    delta($('#d-ocu'), a.ocupacao, ant.ocupacao, { tipo: 'pp' });
    $('#k-can').textContent = `${String(a.taxaCancelamento).replace('.', ',')}%`;
    $('#s-can').textContent = `${a.canceladas} cancelada${a.canceladas === 1 ? '' : 's'} · ${a.faltas} falta${a.faltas === 1 ? '' : 's'} de ${a.total}`;
    delta($('#d-can'), a.taxaCancelamento, ant.taxaCancelamento, { tipo: 'pp', melhorMenor: true });

    // Demanda por horário: só as horas em que houve funcionamento ou reserva.
    const horas = a.porHora.map((v, hr) => ({ hr, v }));
    const usadas = horas.filter((x) => x.v > 0).map((x) => x.hr);
    const ini = Math.min(8, ...usadas), fim = Math.max(22, ...usadas);
    const janela = horas.filter((x) => x.hr >= ini && x.hr <= fim);
    const maxH = Math.max(...janela.map((x) => x.v));
    const picos = maxH > 0 ? janela.filter((x) => x.v === maxH).map((x) => `${String(x.hr).padStart(2, '0')}h`) : [];
    colunas($('#g-horas'), janela, {
      rotulo: (x) => `${String(x.hr).padStart(2, '0')}h`, valor: (x) => x.v,
      dica: (x) => `${String(x.hr).padStart(2, '0')}h – ${String(x.hr + 1).padStart(2, '0')}h\n${num(x.v)} hora${x.v === 1 ? '' : 's'} reservada${x.v === 1 ? '' : 's'}`,
    });
    $('#n-pico').textContent = picos.length ? `Pico: ${picos.join(' e ')}` : 'Sem aluguéis no período';
    tabela($('#t-g-horas'), ['Horário', 'Horas reservadas'], janela.map((x) => [`${String(x.hr).padStart(2, '0')}h`, num(x.v)]));

    barrasH($('#g-mod'), a.modalidades, {
      nome: (m) => m.nome, valor: (m) => m.reservas, texto: (m) => `${String(m.pct).replace('.', ',')}%`,
      sub: (m) => `${alugueis(m.reservas)} · ${moeda(m.valor)}`, vazio: 'Sem aluguéis no período.',
    });

    const dias = a.porDia;
    const maior = dias.reduce((m, d, i) => (d.valor > dias[m].valor ? i : m), 0);
    $('#g-dia').dataset.moeda = '1';
    colunas($('#g-dia'), dias, {
      rotulo: (d) => dataBr(d.data), valor: (d) => d.valor,
      dica: (d) => `${semana(d.data)}, ${dataBr(d.data)}\n${moeda(d.valor)} · ${alugueis(d.reservas)}`,
    });
    $('#n-dia').textContent = dias[maior]?.valor ? `Maior: ${dataBr(dias[maior].data)}` : '';
    tabela($('#t-g-dia'), ['Dia', 'Aluguéis', 'Valor'], dias.map((d) => [`${semana(d.data)}, ${dataBr(d.data)}`, num(d.reservas), moeda(d.valor)]));

    barrasH($('#g-quad'), a.quadras, {
      nome: (q) => q.nome, valor: (q) => q.ocupacao, texto: (q) => `${String(q.ocupacao).replace('.', ',')}%`,
      sub: (q) => `${alugueis(q.reservas)} · ${moeda(q.valor)}`, vazio: 'Nenhuma quadra ativa.',
    });

    const ROT = { reserva: ['cal', 'Nova reserva'], cancelamento: ['x', 'Cancelamento'], checkin: ['login', 'Check-in'] };
    $('#atividades').replaceChildren(...(j.atividades.length ? j.atividades.map((x) => h('div', { class: `atividade ${x.tipo}` },
      h('span', { class: 'atividade-ico' }, ico(ROT[x.tipo][0], 'ico p')),
      h('div', {}, h('b', {}, x.cliente), h('small', {}, `${ROT[x.tipo][1]}${x.tipo === 'reserva' && x.origem === 'balcao' ? ' no balcão' : ''} · ${x.quadra} (${x.modalidade}) · ${dataBr(x.inicio)} às ${x.inicio.slice(11, 16)}`)),
      h('span', { class: 'atividade-quando' }, quando(x.quando, j.agora))))
      : [h('p', { class: 'vazio-hoje' }, 'Nenhuma atividade ainda.')]));
  }

  function quando(t, agora) {
    const min = (s) => Date.parse(`${s.replace(' ', 'T')}:00Z`) / 60000;
    const d = Math.round(min(agora) - min(t));
    if (d < 1) return 'Agora';
    if (d < 60) return `Há ${d} min`;
    if (d < 1440) return `Há ${Math.floor(d / 60)} h`;
    return `${dataBr(t)} ${t.slice(11, 16)}`;
  }

  $('#periodo').addEventListener('change', carregar);
  carregar();
})();
