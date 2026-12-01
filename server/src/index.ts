import cors from 'cors';
import express from 'express';

import pkg from '../package.json' with { type: 'json' };
import { suggestFollowUps } from './ai/follow-ups';
import { getModel } from './ai/model';
import { loadAccount } from './data/account';
import { loadTransactions } from './data/transactions';
import { aiEnabled, env } from './env';
import { createCategoriseRouter } from './routes/categorise';
import { createChatRouter } from './routes/chat';

// Validated once at startup: a broken fixture should stop the server, not a request.
const transactions = loadTransactions();
const account = loadAccount();

const app = express();
app.use(cors()); // local development only; tighten before any deployment
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString(), version: pkg.version });
});

app.get('/transactions', (_req, res) => {
  res.json(transactions);
});

// M2: the first endpoint that calls the model. See routes/categorise.ts.
app.use(createCategoriseRouter(getModel));

// M3: a question in, an answer out, with the model calling tools in between.
// P1 added the account (balance, payday, bills) next to the transactions.
// See routes/chat.ts and ai/chat.ts.
// The fourth argument switches on the follow-up chips: a second, small model
// call after each streamed answer (ai/follow-ups.ts). Remove it to switch them off.
app.use(createChatRouter(getModel, transactions, account, suggestFollowUps));

// 0.0.0.0 so a physical phone on the same Wi-Fi can reach the server.
app.listen(env.PORT, '0.0.0.0', () => {
  console.log(`server listening on http://0.0.0.0:${env.PORT}`);
  console.log(`loaded ${transactions.length} fixture transactions`);
  if (!aiEnabled) {
    console.log('OPENAI_API_KEY not set: POST /categorise and POST /chat will return 503');
  }
});
