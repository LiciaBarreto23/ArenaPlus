const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const path = require('node:path');
const { router: authRouter } = require('./auth');
const { router: quadrasRouter } = require('./quadras');
const { router: reservasRouter } = require('./reservas');
const { router: adminRouter } = require('./admin');
const { router: equipeRouter } = require('./equipe');
const { router: mensagensRouter } = require('./mensagens');
const { router: iaRouter } = require('./ia');
const { router: assistenteRouter } = require('./ia-assistente');
const { rotasCaixa } = require('./email');
const { iniciarLembretes } = require('./notificacoes');

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

app.use('/api/auth', authRouter);
app.use('/api/reservas', reservasRouter);
app.use('/api/admin/ia/assistente', assistenteRouter); // chat do administrador com a IA sobre reservas, ocorrências e mensagens
app.use('/api/admin/ia', iaRouter); // US21/US22 — análise com IA local (Ollama)
app.use('/api/admin', adminRouter);
app.use('/api/equipe', equipeRouter);
app.use('/api/mensagens', mensagensRouter);
app.use('/api', quadrasRouter); // /api/quadras e /api/modalidades
app.use('/api', (_req, res) => res.status(404).json({ mensagem: 'Rota não encontrada.' }));

rotasCaixa(app); // /dev/emails: caixa de saída local quando não há SMTP configurado
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
app.get('/', (_req, res) => res.redirect('/login'));

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ mensagem: 'Requisição inválida.' });
  console.error(err);
  res.status(500).json({ mensagem: 'Erro interno do servidor.' });
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => {
    console.log(`Arena+ no ar: http://localhost:${port}`);
    const { MODO } = require('./email');
    console.log(MODO === 'smtp' ? '[email] envio por SMTP ativado' : `[email] sem SMTP: e-mails ficam em http://localhost:${port}/dev/emails`);
  });
  iniciarLembretes(); // lembrete por e-mail antes de cada reserva (US09)
}
module.exports = app;
