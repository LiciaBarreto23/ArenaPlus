# Arena+ Sistema

## Limpar o banco (desenvolvimento)
```bash
npm run db:limpar-reservas   # apaga só as reservas
npm run db:zerar             # apaga o banco inteiro
```

## Telas
| Rota | Perfil | Protótipo |
|---|---|---|
| `/login` | todos | 1 · Login |
| `/cadastro` | público | 2 · Cadastro de Atleta (aba **Atleta**) |
| `/cadastro#administrador` | público | 3 · Cadastro de Administrador (aba **Administrador**) |
| `/cadastro#funcionario` | convidado | Cadastro de Funcionário (aba **Funcionário**) |
| `/admin/dashboard` | administrador | 10 · Administrador › Dashboard (US17) |
| `/admin/reservas` | administrador | 12 · Administrador › Reservas (US18: consultar, editar e gerenciar) |
| `/admin/quadras` | administrador | 14 · Configurações › Quadras |
| `/admin/funcionarios` | administrador | Configurações › Funcionários |
| `/equipe/reservas` | funcionário | 8 · Funcionário › Reservas |
| `/reservas` | atleta | 4 · Painel / 5 · Reserva |
| `/mensagens` | atleta | 6 · Usuário › Mensagens |
| `/equipe/mensagens` | funcionário | 9 · Funcionário › Mensagens |
| `/admin/mensagens` | administrador | 13 · Administrador › Supervisão de Mensagens |

Após o login cada perfil vai direto para a sua tela (administrador → `/admin/dashboard`, atleta → `/reservas`, funcionário → `/equipe/reservas`).
Menu do funcionário: Reservas e Mensagens. O item Mensagens mostra quantas mensagens não lidas há (para o administrador: conversas aguardando resposta).

## Arenas
Cada administrador representa uma arena (o "Nome da arena / complexo" do cadastro) e cada quadra pertence à arena de quem a cadastrou
(`quadra.arena_id`). O administrador só vê e altera as quadras da própria arena; o nome da quadra é único dentro da arena.


## CRUD 1 — Quadras (administrador)
| Ação | Método e rota | Regras |
|---|---|---|
| Cadastrar | `POST /api/quadras` | nome único na arena, preço/h > 0, abertura e fechamento em **hora cheia** (fechamento `00:00` = meia-noite, mínimo 1 h de funcionamento), ao menos uma modalidade |
| Consultar / listar | `GET /api/quadras?status=todas\|ativas\|inativas&q=` · `GET /api/quadras/:id` | administrador: só as da própria arena · atleta: só ativas, filtráveis por `?arena=` |
| Editar | `PUT /api/quadras/:id` | mesmas regras do cadastro; reservas já feitas mantêm horário e valor |
| Desativar / reativar | `PATCH /api/quadras/:id/status` `{ ativa }` | quadra desativada some da tela de reserva; reservas existentes continuam valendo |
| Remover | `DELETE /api/quadras/:id` | só se a quadra **nunca** teve reserva (preserva histórico e indicadores); senão `409` sugerindo desativar |

Modalidades: `GET /api/modalidades` (lista) e `POST /api/modalidades` (administrador cria uma nova direto no formulário da quadra).

## CRUD 2 — Reservas (atleta)
| Ação | Método e rota | Regras |
|---|---|---|
| Criar | `POST /api/reservas` `{ quadraId, modalidadeId, data, horaInicio, duracao }` | quadra ativa; modalidade oferecida na quadra; dentro do horário de funcionamento; horário futuro; até 90 dias à frente; **locação de hora em hora**: início em hora cheia e duração de 1, 2, 3 ou 4 h; sem conflito com outra reserva/bloqueio da quadra nem com outra reserva do próprio atleta. Status inicial `pendente`, origem `online`, valor = preço/h × duração |
| Consultar | `GET /api/reservas?escopo=todas\|proximas\|historico\|canceladas` · `GET /api/reservas/:id` | só as reservas do próprio atleta; reservas cujo horário já passou viram `concluida` |
| Atualizar dados | `PATCH /api/reservas/:id` `{ quadraId?, modalidadeId?, data?, horaInicio?, duracao? }` | só `pendente`/`confirmada`, com **12 h** de antecedência; revalida tudo e recalcula o valor |
| Atualizar status | `PATCH /api/reservas/:id` `{ status: "confirmada" }` | o atleta confirma presença; demais status (check-in, conclusão, não compareceu) ficam para funcionário/administrador |
| Cancelar | `DELETE /api/reservas/:id` `{ motivo? }` | só `pendente`/`confirmada`, com **12 h** de antecedência (US06); grava `cancelada_em` e `motivo_cancelamento` |

Disponibilidade (US04): `GET /api/quadras/:id/disponibilidade?data=AAAA-MM-DD` devolve horário de funcionamento e intervalos ocupados
(reservas e `bloqueio_horario`), sem expor quem reservou. A tela monta a grade de horários livres a partir disso.

**Concorrência (risco R3):** a checagem de conflito e a gravação acontecem na mesma transação `BEGIN IMMEDIATE`; se outra pessoa
pegar o horário no meio do caminho, a API responde `409` e a tela recarrega a grade.

## Funcionários (administrador)
1. O administrador abre **Configurações › Funcionários**, clica em **Novo funcionário** e informa só o e-mail (vira um convite).
2. O funcionário abre `/cadastro#funcionario` (link com botão "Copiar link" na própria tela), informa o e-mail convidado,
   o sistema confirma o convite e mostra o nome da arena; ele completa nome, telefone e senha (mínimo 8) e a conta é criada
   com perfil `funcionario`, ligada à arena.
3. Na lista o administrador vê ativos, inativos e convites aguardando cadastro; pode **inativar/ativar** uma conta e
   **cancelar** um convite pendente. Funcionário inativo não entra, e a sessão aberta dele cai na próxima ação.
4. **Editar (US20):** no lápis de cada linha, o administrador altera nome, e-mail e telefone do funcionário (o e-mail é o
   login, então precisa continuar único; a senha não muda) ou corrige o e-mail de um convite ainda não usado.

Regras: um e-mail só pode ser convidado por uma arena; e-mail que já tem conta não pode ser convidado; e-mail convidado não
consegue se cadastrar como atleta ou administrador (a aba Atleta avisa e oferece "Cadastrar como funcionário").

| Método e rota | Uso |
|---|---|
| `GET /api/admin/funcionarios` | contas e convites pendentes da arena |
| `POST /api/admin/funcionarios` `{ email }` | cria o convite |
| `PUT /api/admin/funcionarios/:id` `{ nome, email, telefone }` | edita os dados do funcionário |
| `PATCH /api/admin/funcionarios/:id/status` `{ ativo }` | ativa/inativa a conta |
| `PUT /api/admin/convites/:id` `{ email }` | corrige o e-mail de um convite pendente |
| `DELETE /api/admin/convites/:id` | cancela um convite pendente |
| `GET /api/auth/convite?email=` | (público) o e-mail tem convite? Devolve só o nome da arena |
| `POST /api/auth/register` `{ tipo: "funcionario", ... }` | cria a conta usando o convite |

## Reservas da arena (administrador) — US18
`/admin/reservas` usa a mesma gestão da equipe (as rotas `/api/equipe/*` aceitam funcionário e administrador, sempre só da
própria arena), sem o painel de check-in do dia e com o resumo do período (reservas, ocupação, valor previsto):
- **Consultar:** calendário (dia, semana, mês) ou **Lista** — todos os aluguéis do período, inclusive cancelados e faltas, com
  busca por cliente (nome, e-mail ou telefone), filtro de situação, quadra e modalidade, e total do período.
- **Editar e gerenciar:** no detalhe da reserva, confirmar, alterar quadra/data/horário/duração, cancelar com motivo, marcar falta,
  check-in/check-out e registrar ocorrência; criar reserva no balcão e bloquear horários.

A Lista também aparece na tela do funcionário. `GET /api/equipe/reservas?inicio=&dias=` devolve os aluguéis do período em todas as situações.

## Reservas da equipe (funcionário) — Épico 4
Tela `/equipe/reservas`, sempre restrita à arena do funcionário:
- **Próximos check-ins** (reservas de hoje sem check-in, com aviso de atraso) e **Em quadra agora** (com check-out), atualizados a cada minuto.
- **Agenda** igual à do administrador (dia/semana/mês, filtros de quadra e modalidade), abrindo em **Dia**. Clicar num horário livre abre a
  nova reserva já preenchida; clicar numa reserva abre o detalhe; clicar num bloqueio permite removê-lo.
- **Nova reserva no balcão (US11):** busca o cliente por nome, e-mail ou telefone, ou **cadastra um novo cliente (US12)** ali mesmo.
  Entra como `confirmada`, origem `balcao`. No balcão vale a hora em andamento (cliente que chegou agora).
- **Gerenciar aluguel (US13):** confirmar, alterar quadra/data/horário/duração (sem a regra de 12 h do atleta), marcar "não compareceu"
  (após o início, sem check-in) e cancelar com motivo (o atleta vê "Cancelada pela arena: motivo").
- **Check-in/check-out (US14):** check-in liberado 30 min antes do início até o fim do horário (status `em_andamento`); check-out conclui.
- **Bloquear horário (US15):** quadra, data, das/até (horas cheias), motivo (manutenção, evento, outro) e descrição. Recusa se houver reserva no período.
- **Ocorrências (US16):** tipo (dano/equipamento, atraso, acidente/lesão, conduta, outro) e descrição, com data e quem registrou.

| Método e rota | Uso |
|---|---|
| `GET /api/equipe/agenda?inicio=&dias=` | agenda da arena (com check-in, check-out e nº de ocorrências) |
| `GET /api/equipe/clientes?q=` · `POST /api/equipe/clientes` | buscar / cadastrar cliente no balcão |
| `GET /api/equipe/reservas/:id` | detalhe com ocorrências e ações permitidas |
| `POST /api/equipe/reservas` | reserva no balcão |
| `PATCH /api/equipe/reservas/:id` | alterar dados e/ou `status: confirmada \| nao_compareceu` |
| `DELETE /api/equipe/reservas/:id` `{ motivo }` | cancelar |
| `POST /api/equipe/reservas/:id/checkin` · `/checkout` | check-in / check-out |
| `POST /api/equipe/reservas/:id/ocorrencias` | registrar ocorrência |
| `POST /api/equipe/bloqueios` · `DELETE /api/equipe/bloqueios/:id` | bloquear / desbloquear |

Cliente cadastrado no balcão recebe conta sem senha conhecida: para usar o site ele precisará da recuperação de senha (US03, ainda não feita).

## Dashboard administrativo — US17
`/admin/dashboard` (tela inicial do administrador), com seletor de período (últimos 7 dias, últimos 30 dias, este mês,
mês passado, últimos 90 dias) e comparação com o período anterior de mesmo tamanho:
- **Valores movimentados** (soma dos aluguéis válidos do período, com quanto já foi realizado), **total de aluguéis**
  (ticket médio, online × balcão), **taxa de ocupação** (horas reservadas ÷ horas de funcionamento das quadras ativas) e
  **taxa de cancelamento** (canceladas ÷ todas as reservas do período, com o número de faltas).
- **Demanda por horário** (horários de pico em destaque), **modalidades** (participação e valor), **valores por dia**,
  **ocupação por quadra** e **atividades recentes** (novas reservas, cancelamentos e check-ins).
- Cada gráfico tem dica ao passar o mouse e "Ver dados em tabela". Aluguel válido = pendente, confirmado, em quadra ou concluído.

`GET /api/admin/dashboard?periodo=7d|30d|mes|mes_passado|90d` devolve todos os números já agregados (é também a entrada
prevista para a análise com IA, US21/US22).

## Mensagens — Épico 3 (US08, US10)
- **Uma conversa por cliente e arena.** O cliente abre pelo botão "Nova conversa" (escolhe a arena) ou pelo link
  "Falar com a arena sobre esta reserva" no card da reserva; nesse caso a conversa mostra a reserva no topo.
- **A equipe inteira da arena atende:** funcionários e administrador veem as mesmas conversas, com filtros Todas / Não lidas /
  Aguardando, busca por cliente ou atendente e há quanto tempo o cliente espera resposta.
- **Nome de quem respondeu:** o cliente vê o primeiro nome da pessoa da arena acima de cada resposta (ex.: **João** — "Sim, temos sim").
  A equipe vê nome completo e perfil ("João Pereira · Funcionário"), então o administrador sabe quem atendeu.
- **Supervisão (US10):** o administrador vê indicadores (tempo médio de resposta, conversas, aguardando resposta, aguardando há
  mais de 15 min) e pode responder. Só abrir a conversa não a marca como lida para a equipe; responder marca.
- **Leitura:** ✓ enviada, ✓✓ lida pelo outro lado. A tela atualiza sozinha (conversa aberta a cada 4 s, lista a cada 12 s).
- **Retenção:** mensagens com mais de 30 dias são apagadas automaticamente (ao iniciar o servidor e depois de hora em hora);
  conversas que ficam sem mensagens também são removidas. Ajuste com `MENSAGENS_RETENCAO_DIAS` no `.env`.
- Anexos (como o PDF do protótipo) ficaram de fora desta entrega; só texto, até 1000 caracteres.

| Método e rota | Uso |
|---|---|
| `GET /api/mensagens/resumo` | número para o menu |
| `GET /api/mensagens/conversas` | conversas do cliente, ou da arena (equipe) com indicadores |
| `POST /api/mensagens/conversas` `{ arenaId, reservaId? }` | cliente abre/retoma a conversa com a arena |
| `GET /api/mensagens/conversas/:id` | mensagens (marca como lidas as do outro lado, exceto na supervisão do administrador) |
| `POST /api/mensagens/conversas/:id` `{ texto }` | envia mensagem |

## Banco
Tabelas da modelagem (seção 7 do documento): `usuario`, `modalidade`, `quadra`, `quadra_modalidade`, `reserva`, `bloqueio_horario`.
Acrescentados: `quadra.arena_id` e `usuario.arena_id` (arena do funcionário) e a tabela `convite_funcionario`
(`arena_id`, `email` único, `criado_em`, `usado_em`, `usuario_id`), e as tabelas `checkin_checkout`, `ocorrencia`, `conversa` e `mensagem` da modelagem (em `conversa` foi acrescentado `arena_id`,
e `funcionario_id` guarda quem respondeu por último). Bancos antigos são atualizados ao iniciar o servidor.
Datas são gravadas no horário local da arena (`ARENA_TZ`, padrão `America/Sao_Paulo`) como texto `AAAA-MM-DD HH:MM`.
Modalidades iniciais: Futebol Society, Futsal, Vôlei, Vôlei de Praia, Beach Tennis, Futevôlei, Tênis, Padel, Basquete.

## Autenticação — API
| Método | Rota | Resposta |
|---|---|---|
| POST | `/api/auth/register` | `201` usuário + cookie · `400` `{erros:{campo:msg}}` · `409` e-mail já cadastrado |
| POST | `/api/auth/login` | `200` usuário + cookie · `400` campos vazios · `401` credenciais inválidas · `403` conta desativada · `429` muitas tentativas |
| POST | `/api/auth/logout` | `204` |
| GET | `/api/auth/me` | `200` usuário + tela inicial do perfil · `401` sem sessão |

## Segurança
bcrypt (custo 12) · JWT em cookie `HttpOnly` + `SameSite=Lax` (+ `Secure` em produção) · sessão revalidada no banco a cada
requisição · controle de acesso por perfil em todas as rotas de quadras/reservas · atleta só acessa as próprias reservas ·
rate limit no login e no cadastro · Helmet (CSP sem scripts inline) · validação sempre no servidor · conteúdo digitado pelo
usuário é inserido na tela como texto, nunca como HTML.
