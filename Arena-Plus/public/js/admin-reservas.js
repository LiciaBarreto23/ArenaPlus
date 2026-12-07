/* US18 — Reservas da arena (administrador): consulta da agenda; clicar numa reserva mostra os dados do cliente. */
(async () => {
  const { h, moeda, iniciar } = window.Arena;
  if (!(await iniciar({ perfil: 'administrador', pagina: 'reservas' }))) return;

  const $ = (s) => document.querySelector(s);
  const STATUS = { pendente: 'A confirmar', confirmada: 'Confirmada', em_andamento: 'Em quadra', concluida: 'Concluída' };
  const SEM = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const telefone = (t) => (t && t.length >= 10 ? `(${t.slice(0, 2)}) ${t.slice(2, -4)}-${t.slice(-4)}` : t || '—');
  const dataHora = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}` : '—');

  function detalhes(r, dados) {
    const q = dados.quadras.find((x) => x.id === r.quadraId);
    const d = new Date(`${r.inicio.slice(0, 10)}T12:00:00Z`);
    $('#det-tit').textContent = r.cliente.nome;
    $('#det-sub').textContent = `${q?.nome ?? ''} · ${SEM[d.getUTCDay()]}, ${d.getUTCDate()} ${MES[d.getUTCMonth()]}, ${r.inicio.slice(11)}–${r.fim.slice(11)}`;
    const linhas = [
      ['Telefone', telefone(r.cliente.telefone)], ['E-mail', r.cliente.email], ['Quadra', q?.nome ?? '—'], ['Modalidade', r.modalidade],
      ['Horário', `${r.inicio.slice(11)} – ${r.fim.slice(11)}`], ['Valor', moeda(r.valorTotal)], ['Status', STATUS[r.status] || r.status],
      ['Origem', r.origem === 'balcao' ? 'Balcão' : 'Online'], ['Check-in', dataHora(r.checkinEm)], ['Check-out', dataHora(r.checkoutEm)],
      ['Ocorrências', String(r.ocorrencias || 0)], ['Criada em', dataHora(r.criadoEm)],
    ];
    $('#det-lista').replaceChildren(...linhas.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
    $('#dlg-det').showModal();
  }

  window.ArenaAgenda({ endpoint: '/api/admin/agenda', aoClicarReserva: detalhes });
})();
