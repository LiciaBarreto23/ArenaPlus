// Regras de funcionamento e preço de uma quadra (usadas na reserva online, no balcão, no dashboard e no script de teste).
//   - dias_semana: dias em que a quadra fica disponível ('0123456'; 0 = domingo … 6 = sábado).
//   - quadra_preco: preços especiais por faixa de horário e dias da semana (ex.: happy hour de seg a sex, 14h–17h).
//   Cada hora da reserva é cobrada pelo preço da faixa que cobre aquela hora; fora das faixas, vale o preço normal.
// A mesma regra existe no navegador (public/js/app.js) para mostrar o valor antes de confirmar.
const db = require('./db');

const NOMES_DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const diaDaSemana = (data) => new Date(`${data}T12:00:00Z`).getUTCDay();
const emMin = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const fimMin = (h) => (h === '00:00' ? 1440 : emMin(h));
const dinheiro = (v) => Math.round(Number(v) * 100) / 100;
const diasDe = (txt) => [...String(txt ?? '0123456')].map(Number).filter((d) => d >= 0 && d <= 6);

const listarFaixas = db.prepare('SELECT * FROM quadra_preco WHERE quadra_id = ? ORDER BY hora_inicio, id');
function faixasDa(quadraId) {
  return listarFaixas.all(quadraId).map((f) => ({
    id: f.id, nome: f.nome, dias: diasDe(f.dias), horaInicio: f.hora_inicio, horaFim: f.hora_fim, precoHora: dinheiro(f.preco_hora),
  }));
}

/** A quadra (linha do banco) abre nesta data? */
const abreNoDia = (q, data) => diasDe(q.dias_semana).includes(diaDaSemana(data));

/** Faixa de preço que vale numa data e minuto do dia (ou null = preço normal). */
function faixaDaHora(faixas, data, minuto) {
  const d = diaDaSemana(data);
  return faixas.find((f) => f.dias.includes(d) && emMin(f.horaInicio) <= minuto && minuto < fimMin(f.horaFim)) ?? null;
}

/** Valor de uma reserva: cada hora pelo preço da faixa que a cobre, ou pelo preço normal da quadra. */
function valorReserva(q, faixas, data, iniMin, durMin) {
  let v = 0;
  for (let m = iniMin; m < iniMin + durMin; m += 60) {
    const f = faixaDaHora(faixas, data, m);
    v += ((f ? f.precoHora : Number(q.preco_hora)) * Math.min(60, iniMin + durMin - m)) / 60;
  }
  return dinheiro(v);
}

/** Texto para quando a quadra não abre no dia: "A Quadra 4 não fica disponível na segunda (Exclusiva para aulas)." */
const motivoFechada = (q, data) =>
  `A ${q.nome} não fica disponível ${diaDaSemana(data) === 0 || diaDaSemana(data) === 6 ? 'no' : 'na'} ${NOMES_DIAS[diaDaSemana(data)]}${q.aviso_indisponivel ? ` (${q.aviso_indisponivel})` : ''}.`;

module.exports = { NOMES_DIAS, diaDaSemana, diasDe, faixasDa, abreNoDia, faixaDaHora, valorReserva, motivoFechada, fimMin, emMin };
