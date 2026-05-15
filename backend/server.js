const express = require('express');
const cors = require('cors');
const path = require('path');
const scraper = require('./scraper');
const database = require('./database');
const iptuScraper = require('./iptu_scraper');

const app = express();
const PORT = 3001;

app.use(cors());
app.use(express.json());

// ===== Serve frontend static files =====
app.use(express.static(path.join(__dirname, '..')));

// ===== CAPTAÇÃO AUTOMÁTICA API =====
const captacao = require('./captacao');
const dbCaptacao = require('./db_captacao');

// Sources
app.get('/api/captacao/sources', (req, res) => res.json(dbCaptacao.getCaptureSources()));
app.post('/api/captacao/sources', (req, res) => res.json(dbCaptacao.addCaptureSource(req.body)));
app.delete('/api/captacao/sources/:id', (req, res) => {
  dbCaptacao.deleteCaptureSource(req.params.id);
  res.json({ ok: true });
});

// Properties
app.get('/api/captacao/properties', (req, res) => res.json(dbCaptacao.getCapturedProperties()));
app.get('/api/captacao/stats', (req, res) => res.json(dbCaptacao.getCapturedStats()));

// Engine Control
app.post('/api/captacao/start', (req, res) => {
  captacao.startCaptacao(req.body);
  res.json({ ok: true, message: 'Captação iniciada' });
});
app.post('/api/captacao/pause', (req, res) => {
  captacao.pauseCaptacao();
  res.json({ ok: true });
});
app.post('/api/captacao/resume', (req, res) => {
  captacao.resumeCaptacao();
  res.json({ ok: true });
});
app.post('/api/captacao/cancel', (req, res) => {
  captacao.cancelCaptacao();
  res.json({ ok: true });
});

app.get('/api/captacao/status', (req, res) => res.json(captacao.getStatus()));
app.get('/api/captacao/logs', (req, res) => {
  const since = parseInt(req.query.since) || 0;
  res.json(captacao.getLogs(since));
});

app.get('/api/ctmgeo/imoveis', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  res.json(database.getRecent(limit));
});

// ===== Carteira de Imóveis (Venda/Aluguel) =====

app.get('/api/carteira', (req, res) => {
  const filtro = req.query.filtro || 'todos';
  res.json(database.getCarteiraByFinalidade(filtro));
});

app.get('/api/carteira/all', (req, res) => {
  res.json(database.getAllCarteira());
});

app.get('/api/carteira/stats', (req, res) => {
  res.json(database.getCarteiraStats());
});

app.get('/api/carteira/:id', (req, res) => {
  const imovel = database.getCarteiraById(parseInt(req.params.id));
  if (imovel) {
    res.json(imovel);
  } else {
    res.status(404).json({ ok: false, message: 'Imóvel não encontrado na carteira' });
  }
});

app.post('/api/carteira', (req, res) => {
  const result = database.saveCarteira(req.body);
  if (result.saved) {
    res.json({ ok: true, id: result.id });
  } else {
    res.status(400).json({ ok: false, message: result.reason });
  }
});

app.put('/api/carteira/:id', (req, res) => {
  req.body.id = parseInt(req.params.id);
  const result = database.updateCarteira(req.body);
  if (result.saved) {
    res.json({ ok: true });
  } else {
    res.status(400).json({ ok: false, message: result.reason });
  }
});

app.delete('/api/carteira/:id', (req, res) => {
  const result = database.deleteCarteiraById(parseInt(req.params.id));
  if (result.deleted) {
    res.json({ ok: true });
  } else {
    res.status(404).json({ ok: false, message: 'Não encontrado' });
  }
});

app.delete('/api/carteira', (req, res) => {
  const result = database.deleteAllCarteira();
  res.json({ ok: true, count: result.count || 0 });
});

// Confirm a "Precisa Revisar" inscription
app.post('/api/carteira/:id/confirmar', (req, res) => {
  const { inscricao } = req.body;
  if (!inscricao) return res.status(400).json({ ok: false, message: 'Inscrição obrigatória' });
  const result = scraper.confirmarInscricao(parseInt(req.params.id), inscricao);
  if (result.ok) {
    res.json({ ok: true });
  } else {
    res.status(400).json({ ok: false, message: result.reason });
  }
});

// ===== Imóveis Coletados (legacy) =====

app.get('/api/imoveis/all', (req, res) => {
  res.json(database.getAll());
});

app.delete('/api/imoveis/all', (req, res) => {
  const result = database.deleteAllImoveis();
  if (result.deleted) {
    res.json({ ok: true, message: 'Todos os imóveis foram excluídos.', count: result.count });
  } else {
    res.status(500).json({ ok: false, error: result.reason });
  }
});

app.delete('/api/imoveis/:inscricao', (req, res) => {
  const inscricao = req.params.inscricao;
  const result = database.deleteImovelByInscricao(inscricao);
  if (result.deleted) {
    res.json({ ok: true, message: 'Imóvel excluído com sucesso.' });
  } else {
    res.status(404).json({ ok: false, error: 'Imóvel não encontrado ou erro ao excluir.' });
  }
});

app.get('/api/imoveis/count', (req, res) => {
  res.json({ total: database.getCount() });
});

// ===== IPTU/CND API Endpoints =====

app.post('/api/iptu/consultar', (req, res) => {
  const { inscricao, modo } = req.body;
  if (!inscricao) return res.status(400).json({ ok: false, message: 'Inscrição obrigatória' });
  if (modo === 'iptu') {
    iptuScraper.coletarIPTU(inscricao);
  } else if (modo === 'cnd') {
    iptuScraper.coletarCND(inscricao);
  } else {
    return res.status(400).json({ ok: false, message: 'Modo inválido (iptu ou cnd)' });
  }
  res.json({ ok: true, message: `Consulta ${modo.toUpperCase()} iniciada` });
});

app.get('/api/iptu/status', (req, res) => {
  res.json(iptuScraper.getStatus());
});

app.get('/api/iptu/logs', (req, res) => {
  const since = parseInt(req.query.since) || 0;
  res.json(iptuScraper.getLogs(since));
});

app.post('/api/iptu/clear', (req, res) => {
  iptuScraper.clearLogs();
  res.json({ ok: true });
});

// Captcha resolved by user
app.post('/api/iptu/captcha-resolved', (req, res) => {
  iptuScraper.resolveCaptcha();
  res.json({ ok: true, message: 'Captcha marcado como resolvido' });
});

// Retry same inscription
app.post('/api/iptu/retry', (req, res) => {
  const status = iptuScraper.getStatus();
  const inscricao = req.body.inscricao || status.currentInscricao;
  const modo = req.body.modo || status.currentModo || 'iptu';
  if (!inscricao) return res.status(400).json({ ok: false, message: 'Nenhuma inscrição para repetir' });
  iptuScraper.clearLogs();
  if (modo === 'cnd') {
    iptuScraper.coletarCND(inscricao);
  } else {
    iptuScraper.coletarIPTU(inscricao);
  }
  res.json({ ok: true, message: `Retentativa ${modo.toUpperCase()} para ${inscricao}` });
});

// ===== CRM Contatos API =====

app.get('/api/crm/contatos', (req, res) => {
  res.json(database.getAllContatos());
});

app.get('/api/crm/contatos/count', (req, res) => {
  res.json({ total: database.getContatosCount() });
});

app.get('/api/crm/contatos/:inscricao', (req, res) => {
  const contato = database.getContatoByInscricao(req.params.inscricao);
  if (contato) {
    res.json(contato);
  } else {
    res.status(404).json({ ok: false, message: 'Contato não encontrado' });
  }
});

app.post('/api/crm/contatos', (req, res) => {
  const result = database.saveContato(req.body);
  if (result.saved) {
    res.json({ ok: true, contato: result.contato });
  } else {
    res.status(400).json({ ok: false, message: result.reason });
  }
});

app.delete('/api/crm/contatos/:inscricao', (req, res) => {
  const result = database.deleteContatoByInscricao(req.params.inscricao);
  if (result.deleted) {
    res.json({ ok: true, message: 'Contato excluído com sucesso' });
  } else {
    res.status(400).json({ ok: false, message: result.reason || 'Falha ao excluir contato' });
  }
});

// ===== Start server =====
app.listen(PORT, () => {
  console.log(`\n  ╔══════════════════════════════════════╗`);
  console.log(`  ║   NOX Captação – Backend Server      ║`);
  console.log(`  ║   http://localhost:${PORT}              ║`);
  console.log(`  ╚══════════════════════════════════════╝\n`);
  console.log(`  API: http://localhost:${PORT}/api/ctmgeo/status`);
  console.log(`  App: http://localhost:${PORT}/app.html\n`);
});
