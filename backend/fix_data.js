const Database = require('better-sqlite3');
const db = new Database('./data/imoveis.db');

// Fix corrupted lote field
db.exec("UPDATE imoveis_ctmgeo SET lote = NULL WHERE lote = 'amento'");

// Fix logradouro prefix
const rows = db.prepare("SELECT id, logradouro FROM imoveis_ctmgeo WHERE logradouro LIKE 'RUA Rua%' OR logradouro LIKE 'RUA %'").all();
const updateStmt = db.prepare("UPDATE imoveis_ctmgeo SET logradouro = ? WHERE id = ?");
rows.forEach(r => {
  let fixed = r.logradouro.replace(/^RUA\s+Rua\s+/i, 'Rua ').replace(/^RUA\s+/i, 'Rua ');
  updateStmt.run(fixed, r.id);
});

console.log('Fixed', rows.length, 'logradouro records');
console.log('Done. Total records:', db.prepare('SELECT COUNT(*) as c FROM imoveis_ctmgeo').get().c);
