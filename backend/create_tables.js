const Database = require('better-sqlite3');
const path = require('path');
const dbPath = path.join(__dirname, 'database.sqlite');
const db = new Database(dbPath);

console.log('Criando novas tabelas de captação automática...');

db.exec(`
CREATE TABLE IF NOT EXISTS capture_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  url TEXT,
  source_type TEXT,
  purpose TEXT,
  status TEXT DEFAULT 'active',
  last_run_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS captured_properties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,
  purpose TEXT,
  property_type TEXT,
  price TEXT,
  street TEXT,
  number TEXT,
  neighborhood TEXT,
  city TEXT,
  state TEXT,
  zip_code TEXT,
  full_address TEXT,
  unit_number TEXT,
  block TEXT,
  area_total TEXT,
  area_built TEXT,
  bedrooms TEXT,
  parking_spaces TEXT,
  source_url TEXT,
  source_name TEXT,
  source_status TEXT,
  availability_status TEXT,
  ctmgeo_general_registration TEXT,
  ctmgeo_individual_registration TEXT,
  ctmgeo_units_json TEXT,
  confidence TEXT,
  status TEXT,
  notes TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS capture_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_property_id INTEGER,
  source_id INTEGER,
  step TEXT,
  message TEXT,
  status TEXT,
  raw_data_json TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ctmgeo_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_property_id INTEGER,
  searched_address TEXT,
  attempt_number INTEGER,
  result_found BOOLEAN,
  result_address TEXT,
  result_registration TEXT,
  result_units_json TEXT,
  confidence TEXT,
  validation_json TEXT,
  error_message TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`);

console.log('Tabelas criadas com sucesso!');
db.close();
