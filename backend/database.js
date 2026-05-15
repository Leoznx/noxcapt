const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'imoveis.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Add bloco/unidade columns if they don't exist
try { db.exec('ALTER TABLE imoveis_ctmgeo ADD COLUMN bloco TEXT'); } catch {}
try { db.exec('ALTER TABLE imoveis_ctmgeo ADD COLUMN unidade TEXT'); } catch {}

// Create table (if first run)
db.exec(`
  CREATE TABLE IF NOT EXISTS imoveis_ctmgeo (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    inscricao_imobiliaria TEXT UNIQUE,
    cadastro TEXT,
    logradouro TEXT,
    numero TEXT,
    bairro TEXT,
    complemento TEXT,
    tipo_imovel TEXT DEFAULT 'Indefinido',
    area_terreno REAL,
    area_construida REAL,
    testada REAL,
    quadra TEXT,
    lote TEXT,
    bloco TEXT,
    unidade TEXT,
    matricula TEXT,
    coordenada_x REAL,
    coordenada_y REAL,
    origem_url TEXT DEFAULT 'https://camboriu.ctmgeo.com.br/mapa/modulos/cadastro-imobiliario/',
    dados_brutos_json TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);

// Prepared statements
const upsertStmt = db.prepare(`
  INSERT INTO imoveis_ctmgeo (
    inscricao_imobiliaria, cadastro, logradouro, numero, bairro, complemento,
    tipo_imovel, area_terreno, area_construida, testada, quadra, lote,
    bloco, unidade, matricula, coordenada_x, coordenada_y, origem_url, dados_brutos_json
  ) VALUES (
    @inscricao_imobiliaria, @cadastro, @logradouro, @numero, @bairro, @complemento,
    @tipo_imovel, @area_terreno, @area_construida, @testada, @quadra, @lote,
    @bloco, @unidade, @matricula, @coordenada_x, @coordenada_y, @origem_url, @dados_brutos_json
  )
  ON CONFLICT(inscricao_imobiliaria) DO UPDATE SET
    cadastro=excluded.cadastro,
    logradouro=excluded.logradouro,
    numero=excluded.numero,
    bairro=excluded.bairro,
    complemento=excluded.complemento,
    tipo_imovel=excluded.tipo_imovel,
    area_terreno=excluded.area_terreno,
    area_construida=excluded.area_construida,
    testada=excluded.testada,
    quadra=excluded.quadra,
    lote=excluded.lote,
    bloco=excluded.bloco,
    unidade=excluded.unidade,
    matricula=excluded.matricula,
    coordenada_x=excluded.coordenada_x,
    coordenada_y=excluded.coordenada_y,
    dados_brutos_json=excluded.dados_brutos_json,
    updated_at=datetime('now','localtime')
`);

const selectAllStmt = db.prepare('SELECT * FROM imoveis_ctmgeo ORDER BY updated_at DESC');
const selectRecentStmt = db.prepare('SELECT * FROM imoveis_ctmgeo ORDER BY updated_at DESC LIMIT ?');
const countStmt = db.prepare('SELECT COUNT(*) as total FROM imoveis_ctmgeo');

function normalize(text) {
  if (!text) return '';
  return text.replace(/\s+/g, ' ').trim();
}

// Detect property type from data
function detectTipo(data) {
  const raw = JSON.stringify(data).toLowerCase();
  if (raw.includes('apartamento') || raw.includes('edifício') || raw.includes('edificio') || raw.includes('bloco') || raw.includes('andar'))
    return 'Apartamento';
  if (raw.includes('prédio') || raw.includes('predio') || raw.includes('condomínio') || raw.includes('condominio'))
    return 'Prédio';
  if (raw.includes('sala comercial') || raw.includes('sala') || raw.includes('loja') || raw.includes('comercial'))
    return 'Sala Comercial';
  if (raw.includes('industrial') || raw.includes('galpão') || raw.includes('galpao'))
    return 'Industrial';
  const areaConstruida = parseFloat(data.area_construida) || 0;
  if (areaConstruida > 0) return 'Casa';
  return 'Terreno';
}

// Detect bloco + unidade from inscription or text
function detectBlocoUnidade(data) {
  const raw = JSON.stringify(data).toLowerCase();
  const inscricao = (data.inscricao_imobiliaria || '').toString();
  let bloco = '', unidade = '';

  // Try patterns like "Bloco A", "Bloco 1", "BL A"
  const blocoMatch = raw.match(/bloco[:\s]*([a-z0-9]+)/i) || raw.match(/bl[:\s]*([a-z0-9]+)/i);
  if (blocoMatch) bloco = blocoMatch[1].toUpperCase();

  // Try unit patterns: "Apto 101", "Unidade 302", "Apt 201"
  const unidadeMatch = raw.match(/(?:apto|apt|unidade|un|sala|sl)[.:\s]*(\d{2,4})/i);
  if (unidadeMatch) unidade = unidadeMatch[1];

  // If inscription has sub-parts like 01.04.126.0133.001 - last part could be unit
  const parts = inscricao.split('.');
  if (parts.length >= 5) {
    const lastPart = parts[parts.length - 1];
    if (!unidade && parseInt(lastPart) > 0) {
      // This might be a unit number for an apartment
      unidade = lastPart.replace(/^0+/, '') || lastPart;
    }
  }

  // Try to extract from complemento
  const comp = (data.complemento || '').toString();
  if (!bloco) {
    const bm = comp.match(/bloco[:\s]*([a-z0-9]+)/i) || comp.match(/bl[:\s]*([a-z0-9]+)/i);
    if (bm) bloco = bm[1].toUpperCase();
  }
  if (!unidade) {
    const um = comp.match(/(?:apto|apt|unidade|un|sala|sl)[.:\s]*(\d+)/i);
    if (um) unidade = um[1];
  }

  return { bloco, unidade };
}

function saveImovel(data) {
  const tipo = data.tipo_imovel || detectTipo(data);
  const { bloco, unidade } = detectBlocoUnidade(data);

  // Clean logradouro: remove double "RUA Rua" prefix
  let logradouro = normalize(data.logradouro) || null;
  if (logradouro) {
    logradouro = logradouro.replace(/^RUA\s+Rua\s+/i, 'Rua ').replace(/^RUA\s+/i, 'Rua ');
  }

  const record = {
    inscricao_imobiliaria: normalize(data.inscricao_imobiliaria) || null,
    cadastro: normalize(data.cadastro) || null,
    logradouro,
    numero: normalize(data.numero) || null,
    bairro: normalize(data.bairro) || null,
    complemento: normalize(data.complemento) || null,
    tipo_imovel: tipo,
    area_terreno: parseFloat(data.area_terreno) || null,
    area_construida: parseFloat(data.area_construida) || null,
    testada: parseFloat(data.testada) || null,
    quadra: normalize(data.quadra) || null,
    lote: normalize(data.lote) || null,
    bloco: data.bloco || bloco || null,
    unidade: data.unidade || unidade || null,
    matricula: normalize(data.matricula) || null,
    coordenada_x: parseFloat(data.coordenada_x) || null,
    coordenada_y: parseFloat(data.coordenada_y) || null,
    origem_url: data.origem_url || 'https://camboriu.ctmgeo.com.br/mapa/modulos/cadastro-imobiliario/',
    dados_brutos_json: typeof data.dados_brutos === 'object' ? JSON.stringify(data.dados_brutos) : (data.dados_brutos_json || null)
  };

  if (!record.inscricao_imobiliaria) return { saved: false, reason: 'sem inscricao' };

  try {
    const info = upsertStmt.run(record);
    const isUpdate = info.changes > 0 && db.prepare('SELECT created_at, updated_at FROM imoveis_ctmgeo WHERE inscricao_imobiliaria = ?').get(record.inscricao_imobiliaria);
    const isDuplicate = isUpdate && isUpdate.created_at !== isUpdate.updated_at;
    return { saved: true, duplicate: isDuplicate, inscricao: record.inscricao_imobiliaria };
  } catch (err) {
    return { saved: false, reason: err.message };
  }
}

function getAll() { return selectAllStmt.all(); }
function getRecent(limit = 20) { return selectRecentStmt.all(limit); }
function getCount() { return countStmt.get().total; }

const deleteImovelStmt = db.prepare('DELETE FROM imoveis_ctmgeo WHERE inscricao_imobiliaria = ?');
const deleteAllImoveisStmt = db.prepare('DELETE FROM imoveis_ctmgeo');

function deleteImovelByInscricao(inscricao) {
  try {
    const info = deleteImovelStmt.run(inscricao);
    return { deleted: info.changes > 0 };
  } catch (err) {
    return { deleted: false, reason: err.message };
  }
}

function deleteAllImoveis() {
  try {
    const info = deleteAllImoveisStmt.run();
    return { deleted: info.changes > 0, count: info.changes };
  } catch (err) {
    return { deleted: false, reason: err.message };
  }
}

// ===== CRM CONTATOS TABLE =====
db.exec(`
  CREATE TABLE IF NOT EXISTS crm_contatos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    inscricao_imobiliaria TEXT UNIQUE,
    nome TEXT,
    cpf TEXT,
    documento_parcial TEXT,
    endereco TEXT,
    bairro TEXT,
    logradouro TEXT,
    numero TEXT,
    tipo_origem TEXT DEFAULT 'Consulta pública',
    status_coleta TEXT DEFAULT 'Novo',
    observacoes TEXT,
    dados_brutos_json TEXT,
    pdf_url TEXT,
    data_coleta TEXT DEFAULT (datetime('now','localtime')),
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);

// Add columns if upgrading from older schema
const crmCols = ['cpf','documento_parcial','logradouro','numero','pdf_url'];
for (const col of crmCols) {
  try { db.exec(`ALTER TABLE crm_contatos ADD COLUMN ${col} TEXT`); } catch {}
}

const upsertContatoStmt = db.prepare(`
  INSERT INTO crm_contatos (
    inscricao_imobiliaria, nome, cpf, documento_parcial, endereco, bairro,
    logradouro, numero, tipo_origem, status_coleta, observacoes, dados_brutos_json, pdf_url
  ) VALUES (
    @inscricao_imobiliaria, @nome, @cpf, @documento_parcial, @endereco, @bairro,
    @logradouro, @numero, @tipo_origem, @status_coleta, @observacoes, @dados_brutos_json, @pdf_url
  )
  ON CONFLICT(inscricao_imobiliaria) DO UPDATE SET
    nome=COALESCE(excluded.nome, crm_contatos.nome),
    cpf=COALESCE(excluded.cpf, crm_contatos.cpf),
    documento_parcial=COALESCE(excluded.documento_parcial, crm_contatos.documento_parcial),
    endereco=COALESCE(excluded.endereco, crm_contatos.endereco),
    bairro=COALESCE(excluded.bairro, crm_contatos.bairro),
    logradouro=COALESCE(excluded.logradouro, crm_contatos.logradouro),
    numero=COALESCE(excluded.numero, crm_contatos.numero),
    tipo_origem=excluded.tipo_origem,
    status_coleta=excluded.status_coleta,
    observacoes=excluded.observacoes,
    dados_brutos_json=excluded.dados_brutos_json,
    pdf_url=COALESCE(excluded.pdf_url, crm_contatos.pdf_url),
    data_coleta=datetime('now','localtime'),
    updated_at=datetime('now','localtime')
`);

const selectAllContatosStmt = db.prepare('SELECT * FROM crm_contatos ORDER BY updated_at DESC');
const selectContatoByInscricaoStmt = db.prepare('SELECT * FROM crm_contatos WHERE inscricao_imobiliaria = ?');
const countContatosStmt = db.prepare('SELECT COUNT(*) as total FROM crm_contatos');

const deleteContatoByInscricaoStmt = db.prepare('DELETE FROM crm_contatos WHERE inscricao_imobiliaria = ?');

function saveContato(data) {
  const record = {
    inscricao_imobiliaria: normalize(data.inscricao_imobiliaria) || null,
    nome: normalize(data.nome) || null,
    cpf: normalize(data.cpf) || null,
    documento_parcial: normalize(data.documento_parcial) || null,
    endereco: normalize(data.endereco) || null,
    bairro: normalize(data.bairro) || null,
    logradouro: normalize(data.logradouro) || null,
    numero: normalize(data.numero) || null,
    tipo_origem: data.tipo_origem || 'Consulta pública',
    status_coleta: data.status_coleta || 'Novo',
    observacoes: normalize(data.observacoes) || null,
    dados_brutos_json: typeof data.dados_brutos === 'object' ? JSON.stringify(data.dados_brutos) : (data.dados_brutos_json || null),
    pdf_url: data.pdf_url || null
  };

  if (!record.inscricao_imobiliaria) return { saved: false, reason: 'sem inscricao' };

  try {
    upsertContatoStmt.run(record);
    const existing = selectContatoByInscricaoStmt.get(record.inscricao_imobiliaria);
    return { saved: true, contato: existing };
  } catch (err) {
    return { saved: false, reason: err.message };
  }
}

function getAllContatos() { return selectAllContatosStmt.all(); }
function getContatoByInscricao(inscricao) { return selectContatoByInscricaoStmt.get(inscricao); }
function getContatosCount() { return countContatosStmt.get().total; }
function deleteContatoByInscricao(inscricao) {
  try {
    const info = deleteContatoByInscricaoStmt.run(inscricao);
    return { deleted: info.changes > 0 };
  } catch (err) {
    return { deleted: false, reason: err.message };
  }
}

// ===== CARTEIRA DE IMÓVEIS (Venda / Aluguel) =====
db.exec(`
  CREATE TABLE IF NOT EXISTS imoveis_carteira (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT,
    finalidade TEXT NOT NULL DEFAULT 'Venda',
    tipo_imovel TEXT DEFAULT 'Casa',
    endereco_completo TEXT,
    logradouro TEXT,
    numero TEXT,
    complemento TEXT,
    bairro TEXT,
    cidade TEXT DEFAULT 'Camboriú',
    estado TEXT DEFAULT 'SC',
    unidade TEXT,
    bloco TEXT,
    inscricao_ctmgeo TEXT,
    inscricao_lote TEXT,
    inscricoes_unidades_json TEXT,
    status_coleta TEXT DEFAULT 'Pendente',
    opcoes_encontradas_json TEXT,
    endereco_busca TEXT,
    observacoes TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);

// Add columns if upgrading from older schema
const carteiraCols = ['inscricao_lote','inscricoes_unidades_json','opcoes_encontradas_json','endereco_busca'];
for (const col of carteiraCols) {
  try { db.exec(`ALTER TABLE imoveis_carteira ADD COLUMN ${col} TEXT`); } catch {}
}

const upsertCarteiraStmt = db.prepare(`
  INSERT INTO imoveis_carteira (
    nome, finalidade, tipo_imovel, endereco_completo, logradouro, numero, complemento,
    bairro, cidade, estado, unidade, bloco, inscricao_ctmgeo, inscricao_lote,
    inscricoes_unidades_json, status_coleta, opcoes_encontradas_json, endereco_busca, observacoes
  ) VALUES (
    @nome, @finalidade, @tipo_imovel, @endereco_completo, @logradouro, @numero, @complemento,
    @bairro, @cidade, @estado, @unidade, @bloco, @inscricao_ctmgeo, @inscricao_lote,
    @inscricoes_unidades_json, @status_coleta, @opcoes_encontradas_json, @endereco_busca, @observacoes
  )
`);

const updateCarteiraStmt = db.prepare(`
  UPDATE imoveis_carteira SET
    nome=@nome, finalidade=@finalidade, tipo_imovel=@tipo_imovel,
    endereco_completo=@endereco_completo, logradouro=@logradouro, numero=@numero,
    complemento=@complemento, bairro=@bairro, cidade=@cidade, estado=@estado,
    unidade=@unidade, bloco=@bloco, inscricao_ctmgeo=@inscricao_ctmgeo,
    inscricao_lote=@inscricao_lote, inscricoes_unidades_json=@inscricoes_unidades_json,
    status_coleta=@status_coleta, opcoes_encontradas_json=@opcoes_encontradas_json,
    endereco_busca=@endereco_busca, observacoes=@observacoes,
    updated_at=datetime('now','localtime')
  WHERE id=@id
`);

const updateCarteiraColetaStmt = db.prepare(`
  UPDATE imoveis_carteira SET
    inscricao_ctmgeo=@inscricao_ctmgeo, inscricao_lote=@inscricao_lote,
    inscricoes_unidades_json=@inscricoes_unidades_json,
    status_coleta=@status_coleta, opcoes_encontradas_json=@opcoes_encontradas_json,
    endereco_busca=@endereco_busca, observacoes=@observacoes,
    updated_at=datetime('now','localtime')
  WHERE id=@id
`);

const selectAllCarteiraStmt = db.prepare('SELECT * FROM imoveis_carteira ORDER BY updated_at DESC');
const selectCarteiraByFinalidadeStmt = db.prepare(`
  SELECT * FROM imoveis_carteira 
  WHERE LOWER(finalidade) IN ('venda','aluguel','locação','para venda','para alugar')
  ORDER BY updated_at DESC
`);
const selectCarteiraVendaStmt = db.prepare(`
  SELECT * FROM imoveis_carteira 
  WHERE LOWER(finalidade) IN ('venda','para venda')
  ORDER BY updated_at DESC
`);
const selectCarteiraAluguelStmt = db.prepare(`
  SELECT * FROM imoveis_carteira 
  WHERE LOWER(finalidade) IN ('aluguel','locação','para alugar')
  ORDER BY updated_at DESC
`);
const selectCarteiraByIdStmt = db.prepare('SELECT * FROM imoveis_carteira WHERE id = ?');
const deleteCarteiraByIdStmt = db.prepare('DELETE FROM imoveis_carteira WHERE id = ?');
const deleteAllCarteiraStmt = db.prepare('DELETE FROM imoveis_carteira');
const countCarteiraStmt = db.prepare('SELECT COUNT(*) as total FROM imoveis_carteira');
const countCarteiraPendenteStmt = db.prepare("SELECT COUNT(*) as total FROM imoveis_carteira WHERE status_coleta = 'Pendente'");
const countCarteiraColetadoStmt = db.prepare("SELECT COUNT(*) as total FROM imoveis_carteira WHERE status_coleta = 'Coletado'");
const countCarteiraRevisarStmt = db.prepare("SELECT COUNT(*) as total FROM imoveis_carteira WHERE status_coleta = 'Precisa Revisar'");
const countCarteiraErroStmt = db.prepare("SELECT COUNT(*) as total FROM imoveis_carteira WHERE status_coleta = 'Erro'");

function saveCarteira(data) {
  // Build full address if not provided
  let enderecoCompleto = data.endereco_completo;
  if (!enderecoCompleto) {
    const parts = [data.logradouro, data.numero, data.bairro].filter(Boolean);
    if (data.cidade) parts.push(data.cidade + (data.estado ? '/' + data.estado : ''));
    enderecoCompleto = parts.join(', ');
  }

  const finalidade = (data.finalidade || 'Venda').trim();
  const validFinalidades = ['venda','aluguel','locação','para venda','para alugar'];
  if (!validFinalidades.includes(finalidade.toLowerCase())) {
    return { saved: false, reason: 'Finalidade inválida. Use: Venda, Aluguel, Locação, Para Venda ou Para Alugar.' };
  }

  const record = {
    nome: normalize(data.nome) || null,
    finalidade: finalidade,
    tipo_imovel: data.tipo_imovel || 'Casa',
    endereco_completo: enderecoCompleto || null,
    logradouro: normalize(data.logradouro) || null,
    numero: normalize(data.numero) || null,
    complemento: normalize(data.complemento) || null,
    bairro: normalize(data.bairro) || null,
    cidade: data.cidade || 'Camboriú',
    estado: data.estado || 'SC',
    unidade: normalize(data.unidade) || null,
    bloco: normalize(data.bloco) || null,
    inscricao_ctmgeo: normalize(data.inscricao_ctmgeo) || null,
    inscricao_lote: normalize(data.inscricao_lote) || null,
    inscricoes_unidades_json: data.inscricoes_unidades_json || null,
    status_coleta: data.status_coleta || 'Pendente',
    opcoes_encontradas_json: data.opcoes_encontradas_json || null,
    endereco_busca: data.endereco_busca || null,
    observacoes: normalize(data.observacoes) || null
  };

  try {
    const info = upsertCarteiraStmt.run(record);
    return { saved: true, id: info.lastInsertRowid };
  } catch (err) {
    return { saved: false, reason: err.message };
  }
}

function updateCarteira(data) {
  if (!data.id) return { saved: false, reason: 'ID obrigatório para atualizar' };

  let enderecoCompleto = data.endereco_completo;
  if (!enderecoCompleto) {
    const parts = [data.logradouro, data.numero, data.bairro].filter(Boolean);
    if (data.cidade) parts.push(data.cidade + (data.estado ? '/' + data.estado : ''));
    enderecoCompleto = parts.join(', ');
  }

  const record = {
    id: data.id,
    nome: normalize(data.nome) || null,
    finalidade: data.finalidade || 'Venda',
    tipo_imovel: data.tipo_imovel || 'Casa',
    endereco_completo: enderecoCompleto || null,
    logradouro: normalize(data.logradouro) || null,
    numero: normalize(data.numero) || null,
    complemento: normalize(data.complemento) || null,
    bairro: normalize(data.bairro) || null,
    cidade: data.cidade || 'Camboriú',
    estado: data.estado || 'SC',
    unidade: normalize(data.unidade) || null,
    bloco: normalize(data.bloco) || null,
    inscricao_ctmgeo: normalize(data.inscricao_ctmgeo) || null,
    inscricao_lote: normalize(data.inscricao_lote) || null,
    inscricoes_unidades_json: data.inscricoes_unidades_json || null,
    status_coleta: data.status_coleta || 'Pendente',
    opcoes_encontradas_json: data.opcoes_encontradas_json || null,
    endereco_busca: data.endereco_busca || null,
    observacoes: normalize(data.observacoes) || null
  };

  try {
    updateCarteiraStmt.run(record);
    return { saved: true };
  } catch (err) {
    return { saved: false, reason: err.message };
  }
}

function updateCarteiraColeta(data) {
  if (!data.id) return { saved: false, reason: 'ID obrigatório' };
  const record = {
    id: data.id,
    inscricao_ctmgeo: data.inscricao_ctmgeo || null,
    inscricao_lote: data.inscricao_lote || null,
    inscricoes_unidades_json: data.inscricoes_unidades_json || null,
    status_coleta: data.status_coleta || 'Pendente',
    opcoes_encontradas_json: data.opcoes_encontradas_json || null,
    endereco_busca: data.endereco_busca || null,
    observacoes: data.observacoes || null
  };
  try {
    updateCarteiraColetaStmt.run(record);
    return { saved: true };
  } catch (err) {
    return { saved: false, reason: err.message };
  }
}

function getAllCarteira() { return selectAllCarteiraStmt.all(); }
function getCarteiraByFinalidade(filtro) {
  if (filtro === 'venda') return selectCarteiraVendaStmt.all();
  if (filtro === 'aluguel') return selectCarteiraAluguelStmt.all();
  return selectCarteiraByFinalidadeStmt.all(); // ambos
}
function getCarteiraById(id) { return selectCarteiraByIdStmt.get(id); }
function deleteCarteiraById(id) {
  try {
    const info = deleteCarteiraByIdStmt.run(id);
    return { deleted: info.changes > 0 };
  } catch (err) {
    return { deleted: false, reason: err.message };
  }
}
function deleteAllCarteira() {
  try {
    const info = deleteAllCarteiraStmt.run();
    return { deleted: true, count: info.changes };
  } catch (err) {
    return { deleted: false, reason: err.message };
  }
}
function getCarteiraCount() { return countCarteiraStmt.get().total; }
function getCarteiraStats() {
  return {
    total: countCarteiraStmt.get().total,
    pendente: countCarteiraPendenteStmt.get().total,
    coletado: countCarteiraColetadoStmt.get().total,
    revisar: countCarteiraRevisarStmt.get().total,
    erro: countCarteiraErroStmt.get().total
  };
}

module.exports = { 
  saveImovel, getAll, getRecent, getCount, db, 
  deleteImovelByInscricao, deleteAllImoveis,
  saveContato, getAllContatos, getContatoByInscricao, getContatosCount, deleteContatoByInscricao,
  // Carteira
  saveCarteira, updateCarteira, updateCarteiraColeta,
  getAllCarteira, getCarteiraByFinalidade, getCarteiraById,
  deleteCarteiraById, deleteAllCarteira, getCarteiraCount, getCarteiraStats
};
