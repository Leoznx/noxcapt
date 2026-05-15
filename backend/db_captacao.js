const Database = require('better-sqlite3');
const path = require('path');
const dbPath = path.join(__dirname, 'database.sqlite');
const db = new Database(dbPath);

// ==========================================
// MÉTODOS DA CAPTAÇÃO AUTOMÁTICA
// ==========================================

const normalize = (s) => s ? s.trim() : null;

// -- FONTES DE BUSCA --
exports.getCaptureSources = () => db.prepare("SELECT * FROM capture_sources").all();
exports.addCaptureSource = (data) => {
  const stmt = db.prepare(`
    INSERT INTO capture_sources (name, url, source_type, purpose, status)
    VALUES (@name, @url, @source_type, @purpose, @status)
  `);
  try {
    const info = stmt.run({
      name: normalize(data.name),
      url: normalize(data.url),
      source_type: normalize(data.source_type) || 'outro',
      purpose: normalize(data.purpose) || 'ambos',
      status: data.status || 'active'
    });
    return { ok: true, id: info.lastInsertRowid };
  } catch(e) { return { ok: false, error: e.message }; }
};
exports.updateSourceStatus = (id, status) => {
  db.prepare("UPDATE capture_sources SET status = @status, updated_at = CURRENT_TIMESTAMP WHERE id = @id").run({ id, status });
};
exports.deleteCaptureSource = (id) => db.prepare("DELETE FROM capture_sources WHERE id = ?").run(id);

// -- CAPTURED PROPERTIES --
exports.saveCapturedProperty = (data) => {
  // Check duplicate by URL
  if (data.source_url) {
    const existing = db.prepare("SELECT id FROM captured_properties WHERE source_url = ?").get(data.source_url);
    if (existing) {
      db.prepare("UPDATE captured_properties SET status = @status, updated_at = CURRENT_TIMESTAMP WHERE id = @id").run({ status: 'duplicated', id: existing.id });
      return { ok: true, id: existing.id, duplicated: true };
    }
  }

  const stmt = db.prepare(`
    INSERT INTO captured_properties (
      title, purpose, property_type, price, street, number, neighborhood, city, state, zip_code, full_address, unit_number, block, area_total, area_built, bedrooms, parking_spaces, source_url, source_name, source_status, availability_status, confidence, status, notes
    ) VALUES (
      @title, @purpose, @property_type, @price, @street, @number, @neighborhood, @city, @state, @zip_code, @full_address, @unit_number, @block, @area_total, @area_built, @bedrooms, @parking_spaces, @source_url, @source_name, @source_status, @availability_status, @confidence, @status, @notes
    )
  `);
  try {
    const info = stmt.run({
      title: normalize(data.title),
      purpose: normalize(data.purpose),
      property_type: normalize(data.property_type),
      price: normalize(data.price),
      street: normalize(data.street),
      number: normalize(data.number),
      neighborhood: normalize(data.neighborhood),
      city: normalize(data.city) || 'Camboriú',
      state: normalize(data.state) || 'SC',
      zip_code: normalize(data.zip_code),
      full_address: normalize(data.full_address),
      unit_number: normalize(data.unit_number),
      block: normalize(data.block),
      area_total: normalize(data.area_total),
      area_built: normalize(data.area_built),
      bedrooms: normalize(data.bedrooms),
      parking_spaces: normalize(data.parking_spaces),
      source_url: normalize(data.source_url),
      source_name: normalize(data.source_name),
      source_status: normalize(data.source_status),
      availability_status: normalize(data.availability_status),
      confidence: normalize(data.confidence) || 'low',
      status: data.status || 'found',
      notes: normalize(data.notes)
    });
    return { ok: true, id: info.lastInsertRowid };
  } catch(e) { return { ok: false, error: e.message }; }
};

exports.updateCapturedPropertyCTMGeo = (id, data) => {
  const stmt = db.prepare(`
    UPDATE captured_properties SET
      ctmgeo_general_registration = @ctmgeo_general_registration,
      ctmgeo_individual_registration = @ctmgeo_individual_registration,
      ctmgeo_units_json = @ctmgeo_units_json,
      status = @status,
      confidence = @confidence,
      notes = @notes,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = @id
  `);
  stmt.run({
    id,
    ctmgeo_general_registration: normalize(data.ctmgeo_general_registration),
    ctmgeo_individual_registration: normalize(data.ctmgeo_individual_registration),
    ctmgeo_units_json: data.ctmgeo_units_json || null,
    status: data.status || 'review_needed',
    confidence: data.confidence || 'low',
    notes: normalize(data.notes)
  });
};

exports.getCapturedProperties = () => db.prepare("SELECT * FROM captured_properties ORDER BY created_at DESC").all();
exports.getCapturedPropertyById = (id) => db.prepare("SELECT * FROM captured_properties WHERE id = ?").get(id);

exports.getCapturedStats = () => {
  return {
    found: db.prepare("SELECT COUNT(*) as c FROM captured_properties WHERE status='found'").get().c,
    validated: db.prepare("SELECT COUNT(*) as c FROM captured_properties WHERE status='validated'").get().c,
    collected: db.prepare("SELECT COUNT(*) as c FROM captured_properties WHERE status='ctmgeo_collected'").get().c,
    review_needed: db.prepare("SELECT COUNT(*) as c FROM captured_properties WHERE status='review_needed'").get().c,
    error: db.prepare("SELECT COUNT(*) as c FROM captured_properties WHERE status='error'").get().c,
    duplicated: db.prepare("SELECT COUNT(*) as c FROM captured_properties WHERE status='duplicated'").get().c,
  };
};

exports.addCaptureLog = (data) => {
  db.prepare(`INSERT INTO capture_logs (captured_property_id, source_id, step, message, status, raw_data_json) VALUES (@captured_property_id, @source_id, @step, @message, @status, @raw_data_json)`).run({
    captured_property_id: data.captured_property_id || null,
    source_id: data.source_id || null,
    step: data.step, message: data.message, status: data.status || 'info', raw_data_json: data.raw_data_json || null
  });
};

exports.clearCaptureLogs = () => db.prepare("DELETE FROM capture_logs").run();
exports.getCaptureLogs = (limit = 100) => db.prepare("SELECT * FROM capture_logs ORDER BY id DESC LIMIT ?").all(limit).reverse();
