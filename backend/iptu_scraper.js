const { chromium } = require('playwright');
const database = require('./database');
const path = require('path');
const fs = require('fs');
const pdfParse = require('pdf-parse');

async function extractPdfText(buffer) {
  if (!buffer || buffer.length < 1000) {
    throw new Error('Buffer PDF vazio ou pequeno demais');
  }

  const magic = buffer.slice(0, 4).toString();

  if (magic !== '%PDF') {
    throw new Error('Buffer recebido não é PDF válido. Magic header: ' + magic);
  }

  addLog('Magic header do PDF: ' + magic, 'success');

  // Tentativa 1: pdf-parse
  try {
    const pdfParseLocal = require('pdf-parse');

    if (typeof pdfParseLocal !== 'function') {
      throw new Error('pdf-parse carregou, mas não retornou função. Tipo: ' + typeof pdfParseLocal);
    }

    const data = await pdfParseLocal(buffer);
    const text = data && data.text ? data.text : '';

    if (text && text.trim().length > 100) {
      addLog('Texto extraído com pdf-parse: ' + text.length + ' caracteres.', 'success');
      return text;
    }

    throw new Error('pdf-parse retornou texto vazio.');
  } catch (e) {
    addLog('Falha no pdf-parse: ' + e.message, 'warning');
  }

  // Tentativa 2: pdfjs-dist
  try {
    const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      disableWorker: true
    });

    const pdf = await loadingTask.promise;
    let fullText = '';

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();

      const pageText = content.items
        .map(item => item.str)
        .join(' ');

      fullText += '\n' + pageText;
    }

    if (fullText && fullText.trim().length > 100) {
      addLog('Texto extraído com pdfjs-dist: ' + fullText.length + ' caracteres.', 'success');
      return fullText;
    }

    throw new Error('pdfjs-dist retornou texto vazio.');
  } catch (e) {
    addLog('Falha no pdfjs-dist: ' + e.message, 'error');
  }

  throw new Error('Nenhum parser conseguiu extrair texto do PDF.');
}


// ===== STATE =====
const STEPS = [
  'Abrindo site',
  'Fechando pop-up inicial',
  'Aguardando validação do captcha',
  'Selecionando tipo de consulta',
  'Inserindo inscrição imobiliária',
  'Clicando em consultar',
  'Aguardando PDF/resultado',
  'Extraindo dados permitidos',
  'Salvando no CRM Contatos',
  'Consulta finalizada'
];

let state = {
  status: 'Parado',
  step: 0,
  stepLabel: '',
  steps: STEPS,
  logs: [],
  lastResult: null,
  captchaWaiting: false,
  currentInscricao: '',
  currentModo: '',
  pdfPage: null,
  downloadedFile: null
};

let captchaResolve = null;
let globalBrowser = null;
let globalContext = null;

async function getActivePageSafe() {
  if (!globalBrowser || !globalBrowser.isConnected()) {
    addLog('Browser não conectado, reabrindo...', 'info');
    globalBrowser = await chromium.launch({ headless: false, args: ['--no-sandbox', '--disable-extensions', '--disable-pdf-extension'] });
    globalContext = null;
  }

  if (!globalContext) {
    const contexts = globalBrowser.contexts();
    if (contexts.length > 0) {
      globalContext = contexts[0];
    } else {
      globalContext = await globalBrowser.newContext({
        viewport: { width: 1300, height: 850 },
        acceptDownloads: true,
        permissions: ['clipboard-read', 'clipboard-write']
      });
    }
    try { await globalContext.grantPermissions(['clipboard-read', 'clipboard-write']); } catch (e) { }
  }

  let pages = globalContext.pages().filter(p => !p.isClosed());
  let page = null;

  if (pages.length === 0) {
    page = await globalContext.newPage();
  } else {
    for (const p of pages) {
      if (p.url().includes('camboriu.atende.net')) {
        page = p;
        break;
      }
    }
    if (!page) page = pages[pages.length - 1];
  }

  if (!page || page.isClosed()) {
    page = await globalContext.newPage();
  }

  addLog(`[Browser] Aba ativa selecionada: ${page.url()}`, 'info');
  return { browser: globalBrowser, context: globalContext, page };
}

function addLog(msg, type = '') {
  const time = new Date().toLocaleTimeString('pt-BR');
  state.logs.push({ time, msg, type });
  if (state.logs.length > 300) state.logs = state.logs.slice(-200);
  console.log(`[IPTU ${time}] ${msg}`);
}

function setStep(n, label) {
  state.step = n;
  state.stepLabel = label || STEPS[n - 1] || '';
  addLog(`[Etapa ${n}/10] ${state.stepLabel}`, 'info');
}

function getStatus() {
  return {
    status: state.status,
    step: state.step,
    stepLabel: state.stepLabel,
    steps: STEPS,
    lastResult: state.lastResult,
    captchaWaiting: state.captchaWaiting,
    currentInscricao: state.currentInscricao,
    currentModo: state.currentModo
  };
}

function getLogs(since = 0) { return state.logs.slice(since); }

function clearLogs() {
  state.logs = [];
  state.lastResult = null;
  state.status = 'Parado';
  state.step = 0;
  state.stepLabel = '';
  state.captchaWaiting = false;
  addLog('Console limpo. Pronto para nova consulta.', 'info');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Wait for selector with 20s timeout
async function safeWait(page, selector, timeout = 20000) {
  try {
    return await page.waitForSelector(selector, { timeout, state: 'visible' });
  } catch {
    return null;
  }
}

// ===== DEBUG: Save screenshot and HTML for diagnostics =====
async function saveDebugScreenshot(page, name) {
  try {
    const debugDir = path.join(__dirname, 'data');
    if (!fs.existsSync(debugDir)) fs.mkdirSync(debugDir, { recursive: true });
    await page.screenshot({ path: path.join(debugDir, `${name}.png`), fullPage: true });
    addLog(`[Debug] Screenshot salva: data/${name}.png`, 'info');
  } catch (e) { addLog(`[Debug] Erro screenshot: ${e.message}`, 'warning'); }
}

async function saveDebugHTML(page, name) {
  try {
    const debugDir = path.join(__dirname, 'data');
    if (!fs.existsSync(debugDir)) fs.mkdirSync(debugDir, { recursive: true });
    const html = await page.content();
    fs.writeFileSync(path.join(debugDir, `${name}.html`), html, 'utf-8');
    addLog(`[Debug] HTML salvo: data/${name}.html`, 'info');
  } catch (e) { addLog(`[Debug] Erro HTML: ${e.message}`, 'warning'); }
}

// ===== getIptuFrame =====
// The IPTU form lives inside an iframe. This function finds and returns the frame.
async function getIptuFrame(page) {
  if (!page || page.isClosed()) {
    addLog('[Frame] A página está fechada, impossível buscar iframe.', 'error');
    throw new Error('Aba do navegador foi fechada indevidamente.');
  }

  const frames = page.frames();
  addLog(`[Frame] Procurando frame correto entre ${frames.length} frame(s)...`, 'info');

  let bestFrame = null;
  let bestScore = -1;

  for (const f of frames) {
    try {
      const text = await f.evaluate(() => document.body.innerText || '').catch(() => '');
      let score = 0;
      if (text.includes('EMISSÃO DA CERTIDÃO DE DÉBITOS')) score += 10;
      if (text.includes('Opção de Emissão')) score += 10;
      if (text.includes('Filtro:')) score += 10;
      if (text.includes('Inscrição Imobiliária')) score += 5;
      if (text.includes('Consultar')) score += 5;

      if (score > bestScore) {
        bestScore = score;
        bestFrame = f;
      }
    } catch (e) {
      // ignore frame access errors
    }
  }

  if (bestFrame && bestScore > 0) {
    addLog(`[Frame] Frame correto identificado com score ${bestScore}.`, 'success');
    return bestFrame;
  }

  addLog('[Frame] Nenhum frame com os dados da prefeitura foi detectado de forma confiável. Usando página principal como fallback.', 'warning');
  return page.mainFrame();
}

// ===== findFiltroInputNearConsultar =====
// Finds the Filtro row: Filtro: [Inscrição Imobiliária] [Igual] [input] [Consultar]
// Works INSIDE the iframe. Returns { frame, input, consultarBtn } or null.
async function findFiltroInputNearConsultar(page) {
  if (!page || page.isClosed()) {
    addLog('[Filtro] A página está fechada.', 'error');
    throw new Error('Target page, context or browser has been closed.');
  }

  addLog('[Filtro] Iniciando busca pela linha Filtro dentro do iframe...', 'info');

  const frame = await getIptuFrame(page);

  // Save debug HTML of the frame content
  try {
    const debugDir = path.join(__dirname, 'data');
    if (!fs.existsSync(debugDir)) fs.mkdirSync(debugDir, { recursive: true });
    const frameHtml = await frame.content();
    fs.writeFileSync(path.join(debugDir, 'debug-iframe-content.html'), frameHtml, 'utf-8');
    addLog('[Debug] HTML do iframe salvo: data/debug-iframe-content.html', 'info');
  } catch (e) { addLog(`[Debug] Erro ao salvar HTML iframe: ${e.message}`, 'warning'); }

  // === STRATEGY 1: Find by "Filtro:" text and row structure ===
  addLog('[Filtro] Estratégia 1: Procurando texto "Filtro:" na página...', 'info');
  const result1 = await frame.evaluate(() => {
    // Find any element containing text "Filtro" (label, span, td, div, etc.)
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
    let filtroNode = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent.trim().toLowerCase().includes('filtro')) {
        filtroNode = walker.currentNode.parentElement;
        break;
      }
    }
    if (!filtroNode) return { error: 'Texto "Filtro:" não encontrado no iframe' };

    // Walk up to find the row/container
    let row = filtroNode;
    for (let i = 0; i < 6; i++) {
      if (!row.parentElement) break;
      row = row.parentElement;
      const selects = row.querySelectorAll('select');
      const inputs = row.querySelectorAll('input[type="text"], input:not([type])');
      if (selects.length >= 1 && inputs.length >= 1) break;
    }

    const selects = Array.from(row.querySelectorAll('select'));
    const inputs = Array.from(row.querySelectorAll('input[type="text"], input:not([type])'));
    const buttons = Array.from(row.querySelectorAll('button, input[type="submit"], input[type="button"], a.btn, a[class*="btn"]'));

    // Filter visible inputs
    const visInputs = inputs.filter(inp => {
      if (inp.type === 'hidden' || inp.type === 'submit' || inp.type === 'checkbox' || inp.type === 'radio') return false;
      const r = inp.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    if (selects.length === 0 && visInputs.length === 0)
      return { error: `Linha do Filtro encontrada mas sem selects (${selects.length}) ou inputs (${visInputs.length})` };

    // Select "Inscrição Imobiliária" in first select
    let select1Set = false;
    if (selects.length >= 1) {
      const s1 = selects[0];
      for (const opt of s1.options) {
        if (opt.text.toLowerCase().includes('inscri')) {
          s1.value = opt.value;
          s1.dispatchEvent(new Event('change', { bubbles: true }));
          select1Set = true;
          break;
        }
      }
    }

    // Select "Igual" in second select — EXACT match to avoid "Menor ou Igual"
    let select2Set = false;
    if (selects.length >= 2) {
      const s2 = selects[1];
      // First pass: exact match "Igual"
      for (const opt of s2.options) {
        if (opt.text.trim() === 'Igual') {
          s2.value = opt.value;
          s2.dispatchEvent(new Event('change', { bubbles: true }));
          select2Set = true;
          break;
        }
      }
      // Second pass fallback: match starting with "Igual" but NOT containing "Menor"
      if (!select2Set) {
        for (const opt of s2.options) {
          const t = opt.text.trim().toLowerCase();
          if (t === 'igual' || (t.startsWith('igual') && !t.includes('menor') && !t.includes('maior'))) {
            s2.value = opt.value;
            s2.dispatchEvent(new Event('change', { bubbles: true }));
            select2Set = true;
            break;
          }
        }
      }
    }

    // Mark the correct input (the one after the selects, before the button)
    if (visInputs.length > 0) {
      // If multiple inputs, pick the one whose x is after the last select
      let targetInput = visInputs[0]; // default: first visible
      if (selects.length > 0) {
        const lastSelectRect = selects[selects.length - 1].getBoundingClientRect();
        for (const inp of visInputs) {
          const ir = inp.getBoundingClientRect();
          if (ir.left >= lastSelectRect.right - 10) {
            targetInput = inp;
            break;
          }
        }
      }
      targetInput.setAttribute('data-nox-filtro-target', 'true');

      // Also mark the button for clicking later
      if (buttons.length > 0) {
        // Find green button or last button in row
        let btn = buttons[buttons.length - 1];
        for (const b of buttons) {
          const style = window.getComputedStyle(b);
          const bg = style.backgroundColor;
          const text = (b.textContent || b.value || '').toLowerCase();
          if (text.includes('consultar') || bg.includes('101, 133') || bg.includes('139, 183') ||
            bg.includes('658504') || b.className.includes('btn-success') || b.className.includes('ipm-button')) {
            btn = b;
            break;
          }
        }
        btn.setAttribute('data-nox-consultar-btn', 'true');
      }

      return {
        found: true,
        select1Set,
        select2Set,
        selectCount: selects.length,
        inputCount: visInputs.length,
        buttonCount: buttons.length,
        inputId: targetInput.id || '',
        inputName: targetInput.name || ''
      };
    }

    return { error: 'Nenhum input visível na linha do Filtro' };
  });

  if (result1.found) {
    addLog(`[Filtro] Estratégia 1 OK! selects=${result1.selectCount} inputs=${result1.inputCount} buttons=${result1.buttonCount}`, 'success');
    addLog(`[Filtro] Select "Inscrição Imobiliária": ${result1.select1Set ? 'OK' : 'não encontrado'}`, result1.select1Set ? 'success' : 'warning');
    addLog(`[Filtro] Select "Igual": ${result1.select2Set ? 'OK' : 'não encontrado'}`, result1.select2Set ? 'success' : 'warning');
    addLog(`Filtro localizado por linha: Filtro > Inscrição Imobiliária > Igual > input > Consultar`, 'success');

    const inp = await frame.$('[data-nox-filtro-target="true"]');
    const btn = await frame.$('[data-nox-consultar-btn="true"]');
    if (inp) {
      await saveDebugScreenshot(page, 'debug-campo-filtro-iptu');
      return { frame, input: inp, consultarBtn: btn };
    }
  }

  addLog(`[Filtro] Estratégia 1 falhou: ${result1.error || 'input não encontrado'}`, 'warning');

  // === STRATEGY 2: Find selects with "Inscrição Imobiliária" option ===
  addLog('[Filtro] Estratégia 2: Procurando select com opção "Inscrição Imobiliária"...', 'info');
  const result2 = await frame.evaluate(() => {
    const allSelects = Array.from(document.querySelectorAll('select'));
    let inscSelect = null;
    for (const sel of allSelects) {
      for (const opt of sel.options) {
        if (opt.text.toLowerCase().includes('inscri')) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          inscSelect = sel;
          break;
        }
      }
      if (inscSelect) break;
    }
    if (!inscSelect) return { error: 'Nenhum select com opção "Inscrição" encontrado' };

    // Go up to shared container
    let container = inscSelect.parentElement;
    for (let i = 0; i < 6; i++) {
      if (!container.parentElement) break;
      container = container.parentElement;
      const inputs = container.querySelectorAll('input[type="text"], input:not([type])');
      const vis = Array.from(inputs).filter(inp => {
        if (inp.type === 'hidden' || inp.type === 'submit') return false;
        const r = inp.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      if (vis.length > 0) {
        vis[vis.length > 1 ? vis.length - 1 : 0].setAttribute('data-nox-filtro-target', 'true');
        // Set "Igual" select if present — EXACT match
        const selects2 = container.querySelectorAll('select');
        for (const s of selects2) {
          if (s === inscSelect) continue;
          let set = false;
          // Exact match first
          for (const o of s.options) {
            if (o.text.trim() === 'Igual') {
              s.value = o.value;
              s.dispatchEvent(new Event('change', { bubbles: true }));
              set = true;
              break;
            }
          }
          if (!set) {
            for (const o of s.options) {
              const t = o.text.trim().toLowerCase();
              if (t === 'igual' || (t.startsWith('igual') && !t.includes('menor') && !t.includes('maior'))) {
                s.value = o.value;
                s.dispatchEvent(new Event('change', { bubbles: true }));
                break;
              }
            }
          }
        }
        // Mark button
        const btns = container.querySelectorAll('button, input[type="submit"], a.btn, a[class*="btn"]');
        if (btns.length > 0) btns[btns.length - 1].setAttribute('data-nox-consultar-btn', 'true');
        return { found: true };
      }
    }
    return { error: 'Input não encontrado no container do select Inscrição' };
  });

  if (result2.found) {
    addLog('[Filtro] Estratégia 2 OK!', 'success');
    const inp = await frame.$('[data-nox-filtro-target="true"]');
    const btn = await frame.$('[data-nox-consultar-btn="true"]');
    if (inp) {
      await saveDebugScreenshot(page, 'debug-campo-filtro-iptu');
      return { frame, input: inp, consultarBtn: btn };
    }
  }
  addLog(`[Filtro] Estratégia 2 falhou: ${result2.error || 'input não encontrado'}`, 'warning');

  // === STRATEGY 3: Find all visible inputs and use boundingBox to pick the correct one ===
  addLog('[Filtro] Estratégia 3: Buscando todos inputs visíveis e validando posição...', 'info');
  const allInputs = await frame.$$('input[type="text"], input:not([type="hidden"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"])');
  const visibleInputs = [];
  for (const inp of allInputs) {
    try {
      const visible = await inp.isVisible();
      if (!visible) continue;
      const box = await inp.boundingBox();
      if (!box || box.width < 20) continue;
      const ph = await inp.getAttribute('placeholder') || '';
      if (ph.toLowerCase().includes('procura') || ph.toLowerCase().includes('pesquis')) continue;
      visibleInputs.push({ inp, box, ph });
    } catch { }
  }
  addLog(`[Filtro] ${visibleInputs.length} inputs visíveis encontrados (excluindo busca)`, 'info');

  // Find selects to determine the "row"
  const allSelects = await frame.$$('select');
  let selectBox = null;
  for (const sel of allSelects) {
    try {
      const vis = await sel.isVisible();
      if (!vis) continue;
      const box = await sel.boundingBox();
      if (box) { selectBox = box; break; }
    } catch { }
  }

  if (selectBox && visibleInputs.length > 0) {
    // Pick input on the same Y row as the select, after the select's X position
    const sameRow = visibleInputs.filter(vi =>
      Math.abs(vi.box.y - selectBox.y) < 30 && vi.box.x > selectBox.x - 10
    );
    if (sameRow.length > 0) {
      addLog(`[Filtro] Estratégia 3: Encontrado ${sameRow.length} input(s) na mesma linha do select`, 'success');
      const target = sameRow[0];
      await saveDebugScreenshot(page, 'debug-campo-filtro-iptu');
      return { frame, input: target.inp, consultarBtn: null };
    }
  }

  // Absolute fallback: if there's exactly 1 visible input, use it
  if (visibleInputs.length === 1) {
    addLog('[Filtro] Estratégia 3: Único input visível encontrado, usando como fallback', 'warning');
    return { frame, input: visibleInputs[0].inp, consultarBtn: null };
  }

  addLog('Campo Filtro correto não encontrado. Automação cancelada para evitar preenchimento errado.', 'error');
  await saveDebugScreenshot(page, 'debug-erro-iptu');
  await saveDebugHTML(page, 'debug-iptu-page');
  return null;
}

// Find button by text patterns
async function findButton(page, texts) {
  for (const text of texts) {
    try {
      const btn = page.locator(`button:has-text("${text}"), input[value="${text}"], a:has-text("${text}")`).first();
      if (await btn.isVisible({ timeout: 2000 })) {
        addLog(`[Botão encontrado] "${text}"`, 'success');
        return btn;
      }
    } catch { }
  }
  // Fallback: submit button
  try {
    const submit = page.locator('button[type="submit"], input[type="submit"]').first();
    if (await submit.isVisible({ timeout: 2000 })) {
      addLog('[Botão encontrado] type=submit', 'success');
      return submit;
    }
  } catch { }
  return null;
}

// Close popups/modals/cookie banners
async function closePopups(page) {
  const closeSelectors = [
    'button.close', '.modal .close', '[class*="close-btn"]',
    '[aria-label="Close"]', '[aria-label="Fechar"]',
    '.modal-header button', '.popup-close',
    'button:has-text("Fechar")', 'button:has-text("OK")',
    'button:has-text("Aceitar")', 'button:has-text("Concordo")',
    'button:has-text("Entendi")', '[class*="cookie"] button',
    '[id*="cookie"] button', '.lgpd button'
  ];
  let closed = 0;
  for (const sel of closeSelectors) {
    try {
      const btns = await page.$$(sel);
      for (const b of btns) {
        if (await b.isVisible()) {
          await b.click();
          closed++;
          await sleep(500);
        }
      }
    } catch { }
  }
  return closed;
}

// Detect captcha on page
async function detectCaptcha(page) {
  try {
    const captchaSelectors = [
      'iframe[src*="recaptcha"]', 'iframe[src*="hcaptcha"]',
      '[class*="captcha"]', '[id*="captcha"]',
      '[class*="recaptcha"]', '[id*="recaptcha"]',
      'iframe[title*="reCAPTCHA"]', '.g-recaptcha'
    ];
    for (const sel of captchaSelectors) {
      const el = await page.$(sel);
      if (el && await el.isVisible()) return true;
    }
  } catch { }
  return false;
}

async function waitForCaptchaResolvedAutomatically(page) {
  state.captchaWaiting = true;
  addLog('Captcha detectado. Aguardando ação manual.', 'warning');

  const timeoutMs = Date.now() + 5 * 60 * 1000; // 5 minutos
  while (Date.now() < timeoutMs) {
    if (!state.captchaWaiting) {
      addLog('Retomando automação após captcha.', 'success');
      return true;
    }
    await sleep(1000);
  }
  throw new Error('Captcha não foi resolvido dentro do tempo limite.');
}

function resolveCaptcha() {
  if (state.captchaWaiting) {
    addLog('Usuário clicou em Continuar após Captcha.', 'info');
    state.captchaWaiting = false;
  }
}

// Fast page ready detection - no networkidle
async function waitForIptuPageReady(page, timeoutMs = 10000) {
  addLog('Aguardando tela IPTU ficar visível...', 'info');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const iptuFrame = await getIptuFrame(page).catch(() => null);
      if (iptuFrame) {
        const ready = await iptuFrame.evaluate(() => {
          const text = document.body.innerText || '';
          const hasTitle = text.includes('EMISSÃO') || text.includes('GUIAS IPTU');
          const hasFilter = text.includes('Filtro');
          const hasSelect = document.querySelectorAll('select').length > 0;
          return hasTitle || hasFilter || hasSelect;
        }).catch(() => false);
        if (ready) {
          addLog('Tela IPTU utilizável detectada, avançando sem esperar carregamento completo.', 'success');
          return iptuFrame;
        }
      }
    } catch { }
    await sleep(500);
  }
  addLog('Timeout aguardando tela IPTU. Tentando continuar...', 'warning');
  return await getIptuFrame(page).catch(() => page.mainFrame());
}

// Extract data from page text – section-based parsing for CND reports
function extractDataFromText(text, inscricao, modo) {
  const result = {
    inscricao: inscricao,
    modo: modo,
    nome: '',
    cpf: '',
    endereco: '',
    logradouro: '',
    numero: '',
    bairro: '',
    cidade: '',
    estado: '',
    quadra: '',
    lote: '',
    complemento: '',
    bloco_apto: '',
    matricula: '',
    codigo_imovel: '',
    area_terreno: '',
    area_construida: '',
    cep: '',
    situacao: '',
    dataEmissao: '',
    referencia: '',
    dados_brutos: text ? text.substring(0, 5000) : ''
  };

  if (!text || text.length < 10) return result;

  // === BLACKLIST: endereços institucionais da prefeitura ===
  const BLACKLIST_ADDRESSES = [
    'getulio vargas',
    'getúlio vargas',
    'rua getulio vargas',
    'rua getúlio vargas',
  ];

  function isBlacklisted(addr) {
    if (!addr) return false;
    const lower = addr.toLowerCase();
    return BLACKLIST_ADDRESSES.some(b => lower.includes(b));
  }

  // === Helper: extract value after label in a set of lines ===
  function findInLines(lines, label) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // Try "Label: Value" on same line
      const regex = new RegExp(label + '\\s*[:]\\s*(.+)', 'i');
      const m = line.match(regex);
      if (m && m[1] && m[1].trim().length > 0) {
        return m[1].trim();
      }
      // Try label on one line, value on next
      if (line.toLowerCase().includes(label.toLowerCase().replace(/[\\(\\)\\?\\|]/g, ''))) {
        const afterColon = line.split(':').slice(1).join(':').trim();
        if (afterColon && afterColon.length > 0) return afterColon;
        if (i + 1 < lines.length && lines[i + 1].trim().length > 0) {
          return lines[i + 1].trim();
        }
      }
    }
    return '';
  }

  // === SECTION SPLITTING ===
  // Try to find "DADOS DO CONTRIBUINTE" and "DADOS DO IMÓVEL URBANO" sections
  const fullText = text;
  let secContribuinte = '';
  let secImovel = '';
  let secFinalidade = '';

  // Normalize section markers
  const contribuinteStart = fullText.search(/DADOS\s+DO\s+CONTRIBUINTE/i);
  const imovelStart = fullText.search(/DADOS\s+DO\s+IM[OÓ]VEL\s+URBANO/i);
  const finalidadeStart = fullText.search(/FINALIDADE/i);

  if (contribuinteStart >= 0 && imovelStart >= 0) {
    secContribuinte = fullText.substring(contribuinteStart, imovelStart);
    addLog('Seção DADOS DO CONTRIBUINTE localizada.', 'success');
  } else if (contribuinteStart >= 0) {
    secContribuinte = fullText.substring(contribuinteStart, finalidadeStart > contribuinteStart ? finalidadeStart : fullText.length);
    addLog('Seção DADOS DO CONTRIBUINTE localizada.', 'success');
  }

  if (imovelStart >= 0) {
    const endPos = finalidadeStart > imovelStart ? finalidadeStart : fullText.length;
    secImovel = fullText.substring(imovelStart, endPos);
    addLog('Seção DADOS DO IMÓVEL URBANO localizada.', 'success');
  }

  if (finalidadeStart >= 0) {
    secFinalidade = fullText.substring(finalidadeStart);
  }

  // Build line arrays per section
  const contribLines = secContribuinte ? secContribuinte.split('\n').map(l => l.trim()).filter(l => l) : [];
  const imovelLines = secImovel ? secImovel.split('\n').map(l => l.trim()).filter(l => l) : [];
  const allLines = fullText.split('\n').map(l => l.trim()).filter(l => l);
  const finalidadeLines = secFinalidade ? secFinalidade.split('\n').map(l => l.trim()).filter(l => l) : [];

  // Use section-specific lines if available, otherwise fall back to full text
  const useContrib = contribLines.length > 2 ? contribLines : allLines;
  const useImovel = imovelLines.length > 2 ? imovelLines : allLines;

  // === EXTRACT FROM CONTRIBUINTE ===

  // Nome/Razão
  let nomeRaw = findInLines(useContrib, 'Nome/Raz[ãa]o') || findInLines(useContrib, 'Nome');
  if (nomeRaw) {
    // Remove leading code like "176209 - "
    nomeRaw = nomeRaw.replace(/^\d+\s*[-–]\s*/, '').trim();
    result.nome = nomeRaw;
    addLog('Nome extraído.', 'success');
  }

  // CPF/CNPJ
  let cpfRaw = findInLines(useContrib, 'CNPJ/CPF') || findInLines(useContrib, 'CPF/CNPJ') || findInLines(useContrib, 'CPF') || findInLines(useContrib, 'CNPJ');
  if (!cpfRaw) {
    const cpfMatch = fullText.match(/(?:CNPJ\/CPF|CPF\/CNPJ|CPF|CNPJ)\s*[:\s]\s*([0-9][0-9.\-\/]+)/i);
    if (cpfMatch) cpfRaw = cpfMatch[1];
  }
  if (cpfRaw) {
    result.cpf = cpfRaw.trim();
    addLog('CPF/CNPJ extraído.', 'success');
  }

  // Endereço do contribuinte (apenas para referência, priorizamos o do imóvel)
  const endContrib = findInLines(useContrib, 'Endere[çc]o');

  // === EXTRACT FROM IMÓVEL URBANO ===

  // Inscrição Imobiliária
  const inscImovel = findInLines(useImovel, 'Ins\\. Imobili[áa]ria') || findInLines(useImovel, 'Inscri[çc][ãa]o Imobili[áa]ria') || findInLines(useImovel, 'Inscri[çc][ãa]o');
  if (inscImovel) result.inscricao = inscImovel;

  // Matrícula
  result.matricula = findInLines(useImovel, 'Matr[íi]cula');

  // Código do Imóvel
  result.codigo_imovel = findInLines(useImovel, 'C[óo]digo do Im[óo]vel') || findInLines(useImovel, 'C[óo]d\\. Im[óo]vel') || findInLines(useImovel, 'C[óo]digo');

  // Endereço do imóvel
  let endImovel = findInLines(useImovel, 'Endere[çc]o');
  if (isBlacklisted(endImovel)) {
    addLog('Endereço institucional ignorado: ' + endImovel, 'warning');
    endImovel = '';
  }

  // Número do imóvel
  let numImovel = findInLines(useImovel, 'N[úu]mero');

  // Se endereço tem número embutido como "Rua AMAZONAS, 141"
  if (endImovel && !numImovel) {
    const addrParts = endImovel.match(/^(.+?)[,\s]+(\d+[A-Za-z]?)$/);
    if (addrParts) {
      endImovel = addrParts[1].trim();
      numImovel = addrParts[2].trim();
    }
  }

  // CEP
  let cepImovel = findInLines(useImovel, 'CEP');
  if (!cepImovel) {
    const cepMatch = secImovel.match(/CEP\s*[:\s]\s*([0-9.\-]+)/i);
    if (cepMatch) cepImovel = cepMatch[1];
  }

  // Bairro do imóvel
  let bairroImovel = findInLines(useImovel, 'Bairro');

  // Cidade do imóvel
  let cidadeImovel = findInLines(useImovel, 'Cidade') || findInLines(useImovel, 'Munic[íi]pio');

  // Estado
  let estadoImovel = findInLines(useImovel, 'Estado') || findInLines(useImovel, 'UF');

  // Quadra
  result.quadra = findInLines(useImovel, 'Quadra');

  // Lote
  result.lote = findInLines(useImovel, 'Lote');

  // Complemento
  result.complemento = findInLines(useImovel, 'Complemento');

  // Bloco/Apto
  let blocoApto = findInLines(useImovel, 'Bloco/Apto') || findInLines(useImovel, 'Bloco') || findInLines(useImovel, 'Apartamento') || findInLines(useImovel, 'Unidade');
  // Clean up "/ 101" -> "101"
  if (blocoApto) {
    blocoApto = blocoApto.replace(/^[\s\/]+/, '').replace(/[\s\/]+$/, '').trim();
  }
  result.bloco_apto = blocoApto;

  // Área Terreno
  result.area_terreno = findInLines(useImovel, '[ÁA]rea do Terreno') || findInLines(useImovel, '[ÁA]rea Terreno');

  // Área Construída
  result.area_construida = findInLines(useImovel, '[ÁA]rea Constru[íi]da');

  // === VALIDATE & ASSIGN: prefer imóvel data over contribuinte ===

  // Endereço: prefer imóvel, fallback to contribuinte
  if (endImovel && !isBlacklisted(endImovel)) {
    result.endereco = endImovel;
    result.logradouro = endImovel;
    addLog('Endereço do imóvel extraído.', 'success');
  } else if (endContrib && !isBlacklisted(endContrib)) {
    result.endereco = endContrib;
    result.logradouro = endContrib;
    // Try to split "Rua AMAZONAS, 141"
    const parts = endContrib.match(/^(.+?)[,\s]+(\d+[A-Za-z]?)$/);
    if (parts && !numImovel) {
      result.endereco = parts[1].trim();
      result.logradouro = parts[1].trim();
      numImovel = parts[2].trim();
    }
    addLog('Endereço extraído do contribuinte (fallback).', 'info');
  }

  result.numero = numImovel || '';
  result.cep = cepImovel || '';

  // Bairro: prefer imóvel
  if (bairroImovel) {
    result.bairro = bairroImovel;
  } else {
    const bairroContrib = findInLines(useContrib, 'Bairro');
    result.bairro = bairroContrib || '';
  }

  // Cidade
  if (cidadeImovel) {
    result.cidade = cidadeImovel;
    if (estadoImovel) result.cidade += ' - ' + estadoImovel;
  } else {
    const cidadeContrib = findInLines(useContrib, 'Cidade');
    result.cidade = cidadeContrib || '';
  }

  result.estado = estadoImovel || '';

  // === SITUAÇÃO / CND STATUS ===
  result.situacao = findInLines(finalidadeLines.length > 0 ? finalidadeLines : allLines, 'Situa[çc][ãa]o');
  result.dataEmissao = findInLines(allLines, 'Data de Emiss[ãa]o') || findInLines(allLines, 'Emitido em');
  result.referencia = findInLines(allLines, 'Refer[êe]ncia');

  if (modo === 'CND') {
    if (fullText.includes('NADA CONSTA') || fullText.includes('nada consta')) {
      result.situacao = result.situacao || 'NADA CONSTA - Certidão Negativa';
    } else if (fullText.includes('CONSTAM DÉBITOS') || fullText.includes('constam débitos') || fullText.includes('CONSTAM DEBITOS')) {
      result.situacao = result.situacao || 'CONSTAM DÉBITOS';
    }
  }

  return result;
}


async function clicarConsultarSeguro(page) {
  for (let tentativa = 1; tentativa <= 5; tentativa++) {
    try {
      addLog(`Tentativa ${tentativa}: relocalizando frame e botão Consultar/Confirmar`, 'info');

      const frame = await getIptuFrame(page).catch(() => page.mainFrame());
      await sleep(800);

      const consultar = frame.locator(
        'button:has-text("Confirmar"), button:has-text("Consultar"), input[value="Consultar"], input[value="Confirmar"], a:has-text("Consultar"), a:has-text("Confirmar")'
      ).first();

      await consultar.waitFor({ state: 'visible', timeout: 15000 });
      await consultar.scrollIntoViewIfNeeded().catch(() => { });
      await consultar.click({ timeout: 15000 });

      addLog('Clique em Consultar/Confirmar executado com sucesso.', 'success');
      return true;

    } catch (error) {
      addLog(`Falha ao clicar em Consultar na tentativa ${tentativa}: ${error.message}`, 'warning');

      if (
        error.message.includes('not attached') ||
        error.message.includes('detached') ||
        error.message.includes('Element is not attached') ||
        error.message.includes('waiting for element to be visible')
      ) {
        addLog('DOM mudou. Relocalizando tudo e tentando novamente...', 'info');
        await sleep(1500);
        continue;
      }

      // Fallback JS
      if (tentativa === 5) {
        addLog('Tentando fallback via JavaScript...', 'warning');
        try {
          const frame = await getIptuFrame(page).catch(() => page.mainFrame());
          await frame.evaluate(() => {
            const elements = Array.from(document.querySelectorAll('button, input, a, span'));
            const btn = elements.find(el => {
              const text = (el.innerText || el.value || el.textContent || '').trim().toLowerCase();
              return text === 'confirmar' || text === 'consultar' || text.includes('confirmar') || text.includes('consultar');
            });
            if (!btn) throw new Error('Botão Consultar/Confirmar não encontrado no DOM atual');
            btn.click();
          });
          addLog('Fallback JavaScript executado no DOM atual', 'success');
          return true;
        } catch (e) {
          throw new Error('Falha total ao clicar em Consultar (Locator e Fallback JS): ' + e.message);
        }
      }
    }
  }
  throw new Error('Não foi possível clicar em Consultar após 5 tentativas');
}


// ===== MODO 1: IPTU =====
async function coletarIPTU(inscricao) {
  state.status = 'Rodando';
  state.lastResult = null;
  state.step = 0;
  state.captchaWaiting = false;
  state.currentInscricao = inscricao;
  state.currentModo = 'iptu';
  addLog('═══ Iniciando MODO 1 – Emissão de Guias IPTU ═══', 'info');
  addLog(`Inscrição: ${inscricao}`, 'info');

  try {
    // Step 1: Open site
    setStep(1);
    const { context, page } = await getActivePageSafe();

    const downloadDir = path.join(__dirname, 'data', 'downloads');
    if (!fs.existsSync(downloadDir)) fs.mkdirSync(downloadDir, { recursive: true });

    state.pdfPage = null;
    state.downloadedFile = null;

    if (!context.listenerCount('page')) {
      context.on('page', (newPage) => {
        state.pdfPage = newPage;
        addLog('[PDF] Nova aba detectada!', 'info');
      });
    }

    if (!page.listenerCount('download')) {
      page.on('download', async (download) => {
        try {
          const filePath = path.join(downloadDir, `iptu_${inscricao.replace(/\./g, '_')}_${Date.now()}.pdf`);
          await download.saveAs(filePath);
          state.downloadedFile = filePath;
          addLog(`[Download] PDF salvo: ${filePath}`, 'success');
        } catch (e) {
          addLog(`[Download] Erro ao salvar: ${e.message}`, 'error');
        }
      });
    }

    const url = 'https://camboriu.atende.net/autoatendimento/servicos/guias-de-iptu/detalhar/1';
    const currentUrl = page.url();

    if (!currentUrl.includes('guias-de-iptu')) {
      addLog(`Abrindo página IPTU: ${url}`, 'info');
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(e => {
        addLog(`Aviso ao carregar página: ${e.message}`, 'warning');
      });
    } else {
      addLog('Já estamos na página de IPTU. Reutilizando aba...', 'info');
    }
    addLog('Página IPTU visível.', 'success');

    // Step 2: Close popups
    setStep(2);
    await sleep(1000);
    const closed = await closePopups(page);
    addLog(`${closed > 0 ? closed + ' pop-up(s) fechado(s).' : 'Nenhum pop-up encontrado.'}`, closed > 0 ? 'success' : 'info');

    // Step 3: Check captcha + wait for page ready
    setStep(3);
    const hasCaptcha = await detectCaptcha(page);
    if (hasCaptcha) {
      await waitForCaptchaResolvedAutomatically(page);
      await sleep(1000);
    } else {
      addLog('Nenhum captcha detectado. Continuando...', 'success');
    }

    // Wait for IPTU iframe to be ready (fast, element-based)
    const readyFrame = await waitForIptuPageReady(page, 10000);

    // Step 4+5: Find Filtro row inside iframe, set selects, find input
    // (findFiltroInputNearConsultar now handles iframe entry + select setup)
    setStep(4);
    addLog('[Procurando campo Filtro dentro do iframe da página]', 'info');
    const filtroResult = await findFiltroInputNearConsultar(page);
    if (!filtroResult) {
      await saveDebugScreenshot(page, 'debug-erro-iptu');
      await saveDebugHTML(page, 'debug-iptu-page');
      throw new Error('Campo Filtro correto não encontrado. Automação cancelada para evitar preenchimento errado.');
    }
    const { frame: iptuFrame, input, consultarBtn } = filtroResult;

    setStep(5);
    addLog('Inscrição preenchida', 'info');
    await input.click();
    await input.fill('');
    await input.type(inscricao, { delay: 60 });
    addLog(`Inscrição preenchida: ${inscricao}`, 'success');

    // Validate selects before clicking Consultar
    addLog('[Validando selects antes de clicar Consultar]', 'info');
    let needsRelocation = false;

    const validation = await iptuFrame.evaluate(() => {
      const selects = Array.from(document.querySelectorAll('select'));
      const result = { corrected: false, ok: true };
      if (selects.length >= 2) {
        const s2 = selects[1];
        const selectedText2 = s2.options[s2.selectedIndex]?.text?.trim() || '';
        if (selectedText2 !== 'Igual') {
          result.ok = false;
          for (const opt of s2.options) {
            if (opt.text.trim() === 'Igual') {
              s2.value = opt.value;
              s2.dispatchEvent(new Event('change', { bubbles: true }));
              result.corrected = true;
              break;
            }
          }
        }
      }
      return result;
    });

    if (validation.corrected || !validation.ok) {
      addLog('Operador incorreto detectado e corrigido para "Igual".', 'warning');
      addLog('Relocalizando frame IPTU após alteração do DOM.', 'info');
      await sleep(1500); // aguardar reload
      needsRelocation = true;
    } else {
      addLog('Operador Igual confirmado.', 'success');
    }

    let activeFrame = iptuFrame;
    if (needsRelocation) {
      const newFiltro = await findFiltroInputNearConsultar(page);
      if (!newFiltro) throw new Error('Não foi possível relocalizar campo filtro após correção.');
      activeFrame = newFiltro.frame;
      const newInput = newFiltro.input;
      await newInput.click();
      await newInput.fill('');
      await newInput.type(inscricao, { delay: 60 });
      addLog('Inscrição confirmada no campo.', 'success');
      await sleep(500);
    }

    // Step 6: Click Consultar button using locators (resilient to DOM changes)
    setStep(6);
    await clicarConsultarSeguro(page);

    // Check for "Menor ou Igual não é permitido" error dialog
    await sleep(2000);
    const frameAfterClick = await getIptuFrame(page).catch(() => page.mainFrame());
    const errorFixed = await frameAfterClick.evaluate(() => {
      const body = document.body.innerText || '';
      if (body.includes('não é permitido') || body.includes('Menor ou Igual')) {
        const okBtns = Array.from(document.querySelectorAll('button, a'));
        for (const b of okBtns) {
          if ((b.textContent || '').trim().toLowerCase() === 'ok') {
            b.click();
            return true;
          }
        }
      }
      return false;
    }).catch(() => false);

    if (errorFixed) {
      addLog('Alerta de operador incorreto bloqueou. Corrigindo e relocalizando...', 'warning');
      await page.waitForLoadState('domcontentloaded').catch(() => { });
      await sleep(1500);

      const newFiltro = await findFiltroInputNearConsultar(page);
      if (newFiltro) {
        addLog('Relocalizando frame antes do clique', 'info');
        // Do not use newFiltro.input.click() because it is ElementHandle
        // Wait for stability and force value using page evaluators
        await newFiltro.frame.evaluate((insc) => {
          const inps = Array.from(document.querySelectorAll('input[type="text"]'));
          if (inps.length > 0) {
            const inp = inps[inps.length - 1]; // fallback last input
            inp.value = insc;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }, inscricao);

        await sleep(1000);
        addLog('Consulta refeita com operador "Igual".', 'success');
        await clicarConsultarSeguro(page);
      }
    }

    // Check captcha again after submit
    await sleep(3000);
    const hasCaptcha2 = await detectCaptcha(page);
    if (hasCaptcha2) {
      setStep(3);
      await waitForCaptchaResolvedAutomatically(page);
      setStep(6);
      addLog('Reenviando consulta após captcha...', 'info');
      await sleep(1000);
    }

    // Step 7: Wait for result, try forma de pagamento + imprimir guia
    setStep(7);
    addLog('Consulta IPTU carregada', 'info');
    await sleep(5000);
    await iptuFrame.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => { });

    // Expandir "Forma de Pagamento: IPTU - PARCELADO"
    addLog('Procurando "Forma de Pagamento: IPTU - PARCELADO"...', 'info');
    const parceladoExpanded = await iptuFrame.evaluate(() => {
      const elements = Array.from(document.querySelectorAll('*'));
      for (const el of elements) {
        if (el.innerText && el.innerText.includes('Forma de Pagamento: IPTU - PARCELADO')) {
          el.click();
          return true;
        }
      }
      return false;
    });

    if (parceladoExpanded) {
      addLog('Forma de pagamento IPTU - PARCELADO localizada', 'success');
      addLog('Forma de pagamento expandida', 'success');
      await sleep(2500); // Aguarda animação de expansão

      // Selecionar o quadradinho da parcela
      const checkboxResult = await iptuFrame.evaluate(() => {
        // Pega todos os checkboxes visíveis na tela
        const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"]')).filter(cb => {
          const rect = cb.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });

        if (checkboxes.length > 0) {
          // Clica no primeiro checkbox livre (geralmente a primeira parcela)
          checkboxes[0].click();
          return true;
        }
        return false;
      });

      if (checkboxResult) {
        addLog('Parcela localizada', 'success');
        await sleep(1500);

        // Verifica se ficou marcado/verde
        const isChecked = await iptuFrame.evaluate(() => {
          const cb = document.querySelector('input[type="checkbox"]:checked');
          return !!cb;
        });

        if (isChecked) {
          addLog('Checkbox da parcela marcado com sucesso', 'success');
        } else {
          addLog('O checkbox foi clicado, mas não parece estar marcado.', 'warning');
        }
      } else {
        addLog('Nenhum checkbox de parcela visível. Tabela vazia?', 'warning');
      }
    } else {
      addLog('Linha "Forma de Pagamento: IPTU - PARCELADO" não encontrada.', 'warning');
    }

    // Clicar em "Imprimir Guias de IPTU"
    addLog('Procurando botão "Imprimir Guias de IPTU"...', 'info');
    let btnImprimirClicado = false;
    for (let tentativa = 1; tentativa <= 3; tentativa++) {
      try {
        const frame = await getIptuFrame(page).catch(() => page.mainFrame());
        const printBtn = frame.locator('button:has-text("Imprimir Guias de IPTU"), button:has-text("Imprimir Guias"), a:has-text("Imprimir Guias"), text="Imprimir Guias de IPTU"').first();
        await printBtn.waitFor({ state: 'visible', timeout: 5000 });
        await printBtn.click();
        addLog('Botão Imprimir Guias de IPTU localizado.', 'success');
        btnImprimirClicado = true;
        break;
      } catch (e) {
        addLog(`Falha ao clicar Imprimir Guias (tentativa ${tentativa})`, 'warning');
        await sleep(1000);
      }
    }

    if (btnImprimirClicado) {
      await sleep(5000);
      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => { });
    } else {
      addLog('Aviso: Botão "Imprimir Guias de IPTU" não encontrado. O fluxo prosseguirá tentando ler os dados na tela.', 'warning');
    }

    // Step 8: Extract data
    setStep(8);
    addLog('Aguardando carregar relatório/PDF...', 'info');

    // Tratamento robusto para aguardar PDF (nova aba, blob, iframe, download)
    let resultText = '';
    let waitAttempts = 0;

    while (waitAttempts < 15 && !resultText) {
      if (state.pdfPage) {
        addLog('Relatório/PDF aberto em nova aba. Lendo conteúdo...', 'info');
        await state.pdfPage.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => { });
        resultText = await state.pdfPage.evaluate(() => document.body.innerText).catch(() => '');
      }

      if (!resultText && state.downloadedFile) {
        addLog('Relatório baixado como PDF. A leitura direta do texto do arquivo requer parser de PDF.', 'info');
        // fallback text if download happened
        resultText = "DOWNLOADED: " + state.downloadedFile;
      }

      if (!resultText) {
        // Tenta ler iframes novos que possam ser o visualizador de PDF
        const frames = page.frames();
        for (const f of frames) {
          const url = f.url();
          if (url.includes('blob') || url.includes('.pdf') || url.includes('relatorio')) {
            resultText = await f.evaluate(() => document.body.innerText).catch(() => '');
            if (resultText && resultText.length > 50) break;
          }
        }
      }

      if (!resultText) {
        // Última tentativa: buscar texto geral da tela que possa indicar sucesso
        const bodyText = await page.evaluate(() => document.body.innerText).catch(() => '');
        if (bodyText.includes('CONTRIBUINTE') || bodyText.includes('Inscrição Imobiliária')) {
          resultText = bodyText;
        }
      }

      if (resultText.length > 50) {
        addLog('Relatório/PDF aberto', 'success');
        break;
      }

      waitAttempts++;
      await sleep(1000);
    }

    if (!resultText || resultText.length < 50) {
      addLog('Não foi possível ler o texto do PDF automaticamente. Tentando extrair os dados da tela principal.', 'warning');
      resultText = await iptuFrame.evaluate(() => document.body.innerText).catch(() => '');
      if (!resultText) resultText = await page.evaluate(() => document.body.innerText).catch(() => '');
    }

    addLog('Extraindo dados do relatório', 'info');
    await saveDebugScreenshot(page, 'debug-resultado-iptu');

    const result = extractDataFromText(resultText, inscricao, 'IPTU');

    // Logs obrigatórios
    if (result.nome) addLog(`Nome encontrado: ${result.nome}`, 'success');
    if (result.cpf) addLog(`CPF encontrado: ${result.cpf}`, 'success');
    if (result.inscricao) addLog(`Inscrição encontrada: ${result.inscricao}`, 'success');
    if (result.rua) addLog(`Rua encontrada: ${result.rua}`, 'success');
    if (result.numero) addLog(`Número encontrado: ${result.numero}`, 'success');
    if (!result.nome && !result.rua) addLog('Atenção: NOME e RUA não localizados no texto.', 'warning');

    state.lastResult = result;

    // Step 9: Save to CRM
    setStep(9);
    const crmData = {
      inscricao_imobiliaria: result.inscricao || inscricao,
      nome: result.nome || '',
      cpf: result.cpf || '',
      logradouro: result.rua || '',
      numero: result.numero || '',
      tipo_origem: 'Coleta IPTU',
      status_coleta: 'Coletado via IPTU',
      observacoes: '',
      dados_brutos: result.dados_brutos,
      pdf_url: state.downloadedFile || ''
    };
    const saveResult = database.saveContato(crmData);
    if (saveResult.saved) {
      addLog('CRM Contatos atualizado com sucesso', 'success');
      state.lastResult.crmContato = saveResult.contato;
    } else {
      addLog(`❌ Erro ao salvar no CRM: ${saveResult.reason}`, 'error');
    }

    // Step 10: Done
    setStep(10);
    state.status = 'Finalizado';
    addLog('═══ Consulta IPTU finalizada com sucesso! ═══', 'success');

  } catch (err) {
    state.status = 'Erro';
    addLog(`❌ ERRO na etapa ${state.step}: ${err.message}`, 'error');
    addLog('A consulta foi interrompida. Use "Tentar novamente" para continuar na mesma aba sem reiniciar.', 'warning');
  }
}

// ===== MODO 2: CND =====
async function coletarCND(inscricao) {
  state.status = 'Rodando';
  state.lastResult = null;
  state.step = 0;
  state.captchaWaiting = false;
  state.currentInscricao = inscricao;
  state.currentModo = 'cnd';
  addLog('═══ Iniciando MODO 2 – Certidão de Débitos ═══', 'info');
  addLog(`Inscrição: ${inscricao}`, 'info');

  try {
    // Step 1
    setStep(1);
    const { context, page } = await getActivePageSafe();

    const downloadDir = path.join(__dirname, 'data', 'downloads');
    if (!fs.existsSync(downloadDir)) fs.mkdirSync(downloadDir, { recursive: true });

    state.pdfPage = null;
    state.downloadedFile = null;

    if (!context.listenerCount('page')) {
      context.on('page', (newPage) => { state.pdfPage = newPage; addLog('[PDF] Nova aba detectada!', 'info'); });
    }

    if (!page.listenerCount('download')) {
      page.on('download', async (download) => {
        try {
          const filePath = path.join(downloadDir, `cnd_${inscricao.replace(/\./g, '_')}_${Date.now()}.pdf`);
          await download.saveAs(filePath);
          state.downloadedFile = filePath;
          addLog(`[Download] PDF salvo: ${filePath}`, 'success');
        } catch (e) { addLog(`[Download] Erro: ${e.message}`, 'error'); }
      });
    }

    const url = 'https://camboriu.atende.net/autoatendimento/servicos/certidao-negativa-de-debitos/detalhar/1';
    const currentUrl = page.url();
    if (!currentUrl.includes('certidao-negativa-de-debitos')) {
      addLog(`[URL] ${url}`, 'info');
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => { });
    } else {
      addLog('Já estamos na página de CND. Reutilizando aba...', 'info');
    }
    addLog('Página carregada.', 'success');

    // Step 2
    setStep(2);
    await sleep(2000);
    const closed = await closePopups(page);
    addLog(`${closed > 0 ? closed + ' pop-up(s) fechado(s).' : 'Nenhum pop-up.'}`, closed > 0 ? 'success' : 'info');

    // Step 3
    setStep(3);
    const hasCaptcha = await detectCaptcha(page);
    if (hasCaptcha) {
      await waitForCaptchaResolvedAutomatically(page);
      await sleep(2000);
    } else {
      addLog('Nenhum captcha detectado.', 'success');
    }

    addLog('[Modo 2 - CND] Tela carregada.', 'info');

    // MODO CND: PEGAR IFRAME
    const frame = await getIptuFrame(page);
    if (!frame) {
      throw new Error('Iframe CND não encontrado.');
    }

    // Step 4: Selecionar "Por Inscrição Imobiliária" na Opção de Emissão
    setStep(4);
    addLog('[Modo 2 - CND] Procurando select "Opção de Emissão"...', 'info');
    try {
      const selects = await frame.$$('select');
      let selectEmissao = null;
      for (const sel of selects) {
        const isBusca = await sel.evaluate(el => el.closest('.busca, #busca, header') !== null);
        if (isBusca) continue;

        const opts = await sel.$$('option');
        let hasInscricaoOpt = false;
        for (const opt of opts) {
          const text = await opt.evaluate(e => e.textContent || '').catch(() => '');
          if (text.toLowerCase().includes('por inscrição imobiliária') || text.toLowerCase().includes('inscrição imobiliária')) {
            hasInscricaoOpt = true;
            break;
          }
        }

        const name = await sel.getAttribute('name') || '';
        const id = await sel.getAttribute('id') || '';
        if (hasInscricaoOpt && !name.toLowerCase().includes('finalidade') && !id.toLowerCase().includes('finalidade')) {
          selectEmissao = sel;
          break;
        }
      }

      if (selectEmissao) {
        const opts = await selectEmissao.$$('option');
        for (const opt of opts) {
          const text = await opt.evaluate(e => e.textContent || '');
          if (text.toLowerCase().includes('por inscrição imobiliária') || text.toLowerCase().includes('inscrição imobiliária')) {
            const val = await opt.getAttribute('value');
            await selectEmissao.selectOption(val);
            addLog('[Modo 2 - CND] Opção de emissão selecionada: Por Inscrição Imobiliária.', 'success');
            await sleep(1500); // Aguardar tela recarregar componentes
            break;
          }
        }
      } else {
        addLog('[Modo 2 - CND] Aviso: Select de emissão não encontrado.', 'warning');
      }
    } catch (e) {
      addLog('[Modo 2 - CND] Erro na Opção de Emissão: ' + e.message, 'error');
    }

    // Step 5: Preencher o campo Inscrição
    setStep(5);
    addLog('[Modo 2 - CND] Procurando campo Inscrição Imobiliária...', 'info');

    // Custom finder for CND to completely avoid global search bar
    let inputInscricao = null;
    const inputs = await frame.$$('input[type="text"], input:not([type])');
    for (const inp of inputs) {
      const isVisible = await inp.isVisible().catch(() => false);
      if (!isVisible) continue;

      const placeholder = await inp.getAttribute('placeholder') || '';
      const name = await inp.getAttribute('name') || '';
      const id = await inp.getAttribute('id') || '';
      const classAttr = await inp.getAttribute('class') || '';

      if (placeholder.toLowerCase().includes('o que você procura') ||
        id.toLowerCase().includes('busca') ||
        classAttr.toLowerCase().includes('busca')) {
        addLog(`[Modo 2 - CND] Campo global ignorado (Placeholder/id: ${placeholder || id}).`, 'info');
        continue;
      }

      // Procura label associado ou texto proximo
      const labelText = await inp.evaluate(el => {
        if (el.labels && el.labels.length > 0) return el.labels[0].innerText;
        let parent = el.parentElement;
        for (let i = 0; i < 3; i++) {
          if (parent && parent.innerText) return parent.innerText;
          parent = parent?.parentElement;
        }
        return '';
      }).catch(() => '');

      if (labelText.toLowerCase().includes('inscrição') ||
        placeholder.toLowerCase().includes('inscrição') ||
        id.toLowerCase().includes('inscricao')) {
        inputInscricao = inp;
        addLog('[Modo 2 - CND] Campo correto de inscrição encontrado.', 'success');
        break;
      }

      // Fallback: se for o único input visível perto dos botões confirmar
      const isNearConfirmar = await inp.evaluate(el => {
        let parent = el.parentElement;
        for (let i = 0; i < 6; i++) {
          if (parent && (parent.innerHTML.includes('Confirmar') || parent.innerHTML.includes('Consultar'))) return true;
          parent = parent?.parentElement;
        }
        return false;
      }).catch(() => false);

      if (isNearConfirmar) {
        inputInscricao = inp;
        addLog('[Modo 2 - CND] Campo próximo a Confirmar encontrado.', 'success');
        break;
      }
    }

    if (!inputInscricao) {
      await saveDebugScreenshot(page, 'debug-erro-cnd');
      await saveDebugHTML(page, 'debug-cnd-page');
      throw new Error('Campo Inscrição Imobiliária não encontrado. Automação cancelada. (A busca global foi bloqueada com sucesso).');
    }

    await inputInscricao.click();
    await inputInscricao.fill('');
    await inputInscricao.type(inscricao, { delay: 60 });
    addLog(`[Modo 2 - CND] Inscrição preenchida: ${inscricao}`, 'success');
    await sleep(1000);

    // Step 6: Selecionar Finalidade = "Certidão por Cadastro Imobiliário"
    setStep(6);
    addLog('[Modo 2 - CND] Procurando campo "Finalidade"...', 'info');
    let finalidadeSelecionada = false;
    let finalidadeSelect = null;
    try {
      const selects = await frame.$$('select');
      for (const sel of selects) {
        const name = (await sel.getAttribute('name')) || '';
        const id = (await sel.getAttribute('id')) || '';
        const text = await sel.evaluate(el => el.innerText || '');
        if (name.toLowerCase().includes('finalidade') || id.toLowerCase().includes('finalidade') || text.toLowerCase().includes('finalidade')) {
          finalidadeSelect = sel;
          break;
        }
      }

      if (finalidadeSelect) {
        // Clicar e focar no select
        await finalidadeSelect.click();
        await sleep(500);

        const opts = await finalidadeSelect.$$('option');
        for (const opt of opts) {
          const text = await opt.evaluate(e => e.textContent || '').catch(() => '');
          if (text.trim() === 'Certidão por Cadastro Imobiliário' || text.includes('Cadastro Imobiliário')) {
            const val = await opt.getAttribute('value');
            await finalidadeSelect.selectOption(val);
            addLog('[Modo 2 - CND] Selecionando finalidade: Certidão por Cadastro Imobiliário.', 'info');
            finalidadeSelecionada = true;
            await sleep(1000);
            break;
          }
        }

        // Verificação obrigatória: se a opção escolhida está realmente ativa no select
        if (finalidadeSelecionada) {
          const selectedText = await finalidadeSelect.evaluate(el => {
            return el.options[el.selectedIndex]?.text || '';
          });
          if (selectedText.includes('Cadastro Imobiliário')) {
            addLog('[Modo 2 - CND] Finalidade selecionada com sucesso.', 'success');
          } else {
            addLog(`[Modo 2 - CND] Erro de verificação: O texto atual é '${selectedText}'. Tentando forçar...`, 'warning');
            await finalidadeSelect.selectOption({ label: 'Certidão por Cadastro Imobiliário' }).catch(() => { });
            await sleep(1000);
            const retryText = await finalidadeSelect.evaluate(el => el.options[el.selectedIndex]?.text || '');
            if (!retryText.includes('Cadastro Imobiliário')) {
              addLog('Erro: não foi possível selecionar a finalidade Certidão por Cadastro Imobiliário.', 'error');
              throw new Error('Falha na validação do campo Finalidade.');
            } else {
              addLog('[Modo 2 - CND] Finalidade forçada com sucesso.', 'success');
            }
          }
        } else {
          addLog('Erro: não foi possível selecionar a finalidade Certidão por Cadastro Imobiliário (opção não encontrada).', 'error');
          throw new Error('Opção de finalidade ausente.');
        }
      } else {
        addLog('[Modo 2 - CND] Select "Finalidade" não foi encontrado na tela.', 'error');
        throw new Error('Select Finalidade não encontrado.');
      }
    } catch (e) {
      throw new Error(`Falha ao selecionar Finalidade: ${e.message}`);
    }

    addLog('[Modo 2 - CND] Clicando em Confirmar.', 'info');

    // === INTERCEPT ALL RESPONSES — detect PDF by %PDF magic bytes ===
    const browserContext = page.context();
    let pdfBuffer = null;
    const networkLog = [];
    addLog('Interceptação de rede iniciada antes do Confirmar.', 'info');

    const responseHandler = async (resp) => {
      try {
        const url = resp.url();
        const ct = (resp.headers()['content-type'] || '').toLowerCase();
        const status = resp.status();
        const urlLower = url.toLowerCase();
        const shouldCheck = (
          ct.includes('pdf') || ct.includes('octet-stream') || ct.includes('binary') ||
          urlLower.includes('relatorio') || urlLower.includes('certidao') ||
          urlLower.includes('imprimir') || urlLower.includes('download') ||
          urlLower.includes('report') || urlLower.includes('.pdf')
        );

        if (shouldCheck && status === 200) {
          const body = await resp.body().catch(() => null);
          if (body && body.length > 1000) {
            const magic = body.slice(0, 5).toString();
            const isPdf = magic.startsWith('%PDF');
            networkLog.push({ url: url.substring(0, 120), status, contentType: ct, bytes: body.length, isPdf });
            if (isPdf) {
              pdfBuffer = body;
              addLog(`PDF REAL identificado por assinatura %PDF: ${body.length} bytes.`, 'success');
              addLog(`URL do PDF: ${url.substring(0, 100)}`, 'info');
              fs.writeFileSync(path.join(__dirname, 'data', 'ultimo-cnd.pdf'), pdfBuffer);
              addLog('PDF salvo em data/ultimo-cnd.pdf.', 'success');
            }
          } else if (body) {
            networkLog.push({ url: url.substring(0, 120), status, contentType: ct, bytes: body.length, isPdf: false });
          }
        }
      } catch (e) { }
    };

    // Also listen on page level (catches iframe sub-requests)
    page.on('response', responseHandler);
    browserContext.on('response', responseHandler);
    const newPagePromise = browserContext.waitForEvent('page', { timeout: 30000 }).catch(() => null);

    // Also listen for downloads
    const cndDownloadDir = path.join(__dirname, 'data');
    browserContext.on('page', async (p) => {
      p.on('download', async (download) => {
        try {
          const fp = path.join(cndDownloadDir, `cnd_${Date.now()}.pdf`);
          await download.saveAs(fp);
          state.downloadedFile = fp;
          addLog(`PDF baixado pela nova aba: ${fp}`, 'success');
        } catch (e) { }
      });
    });

    await clicarConsultarSeguro(page);
    addLog('Clicando em Confirmar.', 'success');

    await sleep(3000);
    if (await detectCaptcha(page)) {
      setStep(3);
      addLog('Captcha detectado. Aguardando ação manual.', 'warning');
      await waitForCaptchaResolvedAutomatically(page);
      setStep(7);
      await sleep(2000);
    }

    // Step 7
    setStep(7);
    addLog('Relatório CND aberto.', 'info');

    const newPage = await newPagePromise;
    if (newPage) {
      addLog('Detectando tipo do relatório: nova aba.', 'info');
      newPage.on('response', responseHandler);
      await newPage.waitForLoadState('load', { timeout: 30000 }).catch(() => { });
    } else {
      addLog('Detectando tipo do relatório: iframe/embed/blob.', 'info');
    }

    // Wait longer for PDF network response
    for (let w = 0; w < 15 && !pdfBuffer; w++) { await sleep(1000); }
    if (!pdfBuffer) await sleep(5000); // extra wait

    page.off('response', responseHandler);
    browserContext.off('response', responseHandler);

    // Save network debug log
    try { fs.writeFileSync(path.join(__dirname, 'data', 'debug-cnd-network.json'), JSON.stringify(networkLog, null, 2), 'utf-8'); } catch (e) { }
    addLog(`Responses capturadas: ${networkLog.length}. PDFs encontrados: ${networkLog.filter(r => r.isPdf).length}.`, 'info');

    let resultText = '';

    // S0: Copy text from active PDF viewer (Ctrl+A / Ctrl+C)
    if (newPage) {
      addLog('Trocando foco para a tela do relatório.', 'info');
      try {
        await newPage.bringToFront();
        addLog(`Página ativa do relatório: ${newPage.url()}`, 'info');
        await newPage.waitForTimeout(2000);

        addLog('PDF visível detectado. Iniciando leitura via seleção e cópia (Ctrl+A/Ctrl+C)...', 'info');

        // Clicar no centro para focar no PDF viewer
        await newPage.mouse.click(700, 450);
        await newPage.waitForTimeout(500);

        // Selecionar tudo
        await newPage.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
        await newPage.waitForTimeout(500);

        // Copiar
        await newPage.keyboard.press(process.platform === 'darwin' ? 'Meta+C' : 'Control+C');
        await newPage.waitForTimeout(500);

        const copiedText = await newPage.evaluate(async () => {
          try { return await navigator.clipboard.readText(); } catch (e) { return ''; }
        });

        if (copiedText && copiedText.length > 100 && (copiedText.includes('DADOS DO CONTRIBUINTE') || copiedText.includes('Nome/Raz'))) {
          resultText = copiedText;
          addLog(`Texto copiado do PDF Viewer com ${resultText.length} caracteres.`, 'success');
        } else {
          addLog('Texto copiado estava vazio ou incompleto. Fallback para parser binário.', 'warning');
        }
      } catch (e) {
        addLog(`Falha ao copiar texto do visualizador: ${e.message}`, 'error');
      }
    }

    // S1: Intercepted buffer
    if ((!resultText || resultText.length < 100) && pdfBuffer && pdfBuffer.length > 500) {
      try {
        const magic = pdfBuffer.slice(0, 4).toString();
        addLog('Magic header do PDF: ' + magic, magic === '%PDF' ? 'success' : 'error');
        if (magic !== '%PDF') throw new Error('Arquivo capturado não é PDF válido');

        fs.writeFileSync(path.join(__dirname, 'data', 'ultimo-cnd.pdf'), pdfBuffer);
        addLog('PDF salvo em data/ultimo-cnd.pdf.', 'success');

        addLog('Extraindo texto com extractPdfText.', 'info');
        resultText = await extractPdfText(pdfBuffer);
        addLog('Texto extraído do PDF com ' + resultText.length + ' caracteres.', resultText.length > 100 ? 'success' : 'error');
      } catch (e) {
        addLog('PDF encontrado, mas parser de PDF falhou. Corrija extractPdfText. Erro: ' + e.message, 'error');
      }
    }

    // S2: Scan ALL frames for embed/object with PDF blob URL, fetch inside browser
    if (!resultText || resultText.length < 100) {
      addLog('Buscando PDF embutido em iframes...', 'info');
      for (const f of page.frames()) {
        if (f === page.mainFrame()) continue;
        try {
          const pdfB64 = await f.evaluate(async () => {
            const els = document.querySelectorAll('embed[type*=pdf], embed[src], object[data], iframe[src]');
            let pdfUrl = null;
            for (const el of els) {
              const src = el.src || el.data || '';
              if (src && (src.includes('blob:') || src.includes('.pdf') || (el.type || '').includes('pdf'))) {
                pdfUrl = src; break;
              }
            }
            if (!pdfUrl) {
              const embeds = document.querySelectorAll('embed');
              if (embeds.length > 0 && embeds[0].src) pdfUrl = embeds[0].src;
            }
            if (!pdfUrl) return null;
            try {
              const r = await fetch(pdfUrl);
              const b = await r.blob();
              const rdr = new FileReader();
              return new Promise(res => { rdr.onloadend = () => res(rdr.result); rdr.readAsDataURL(b); });
            } catch (e) { return null; }
          }).catch(() => null);

          if (pdfB64 && pdfB64.startsWith('data:')) {
            addLog('PDF embutido encontrado em iframe.', 'success');
            const buf = Buffer.from(pdfB64.split(',')[1], 'base64');
            try {
              const magic = buf.slice(0, 4).toString();
              addLog('Magic header do PDF: ' + magic, magic === '%PDF' ? 'success' : 'error');
              if (magic !== '%PDF') throw new Error('Arquivo capturado não é PDF válido');

              fs.writeFileSync(path.join(__dirname, 'data', 'ultimo-cnd.pdf'), buf);
              addLog('PDF salvo em data/ultimo-cnd.pdf.', 'success');

              addLog('Extraindo texto com extractPdfText.', 'info');
              resultText = await extractPdfText(buf);
              addLog('Texto extraído do PDF com ' + resultText.length + ' caracteres.', resultText.length > 100 ? 'success' : 'error');
            } catch (e) {
              addLog('PDF encontrado, mas parser de PDF falhou. Corrija extractPdfText. Erro: ' + e.message, 'error');
            }
            if (resultText.length > 100) break;
          }
        } catch (e) { }
      }
    }

    // S3: New tab download
    if ((!resultText || resultText.length < 100) && newPage) {
      try {
        const r = await browserContext.request.get(newPage.url());
        const buf = await r.body();
        if (buf && buf.length > 500) {
          try {
            const magic = buf.slice(0, 4).toString();
            addLog('Magic header do PDF: ' + magic, magic === '%PDF' ? 'success' : 'error');
            if (magic !== '%PDF') throw new Error('Arquivo capturado não é PDF válido');

            fs.writeFileSync(path.join(__dirname, 'data', 'ultimo-cnd.pdf'), buf);
            addLog('PDF salvo em data/ultimo-cnd.pdf.', 'success');

            addLog('Extraindo texto com extractPdfText.', 'info');
            resultText = await extractPdfText(buf);
            addLog('Texto extraído do PDF com ' + resultText.length + ' caracteres.', resultText.length > 100 ? 'success' : 'error');
          } catch (e) {
            addLog('PDF encontrado, mas parser de PDF falhou. Corrija extractPdfText. Erro: ' + e.message, 'error');
          }
        }
      } catch (e) { }
    }

    // S4: HTML in new tab or iframes (only if contains report data)
    if (!resultText || resultText.length < 100) {
      const sources = newPage ? [newPage.mainFrame(), ...page.frames().filter(f => f !== page.mainFrame())] : page.frames().filter(f => f !== page.mainFrame());
      for (const f of sources) {
        try {
          const t = await f.evaluate(() => document.body.innerText || '').catch(() => '');
          if (t.includes('DADOS DO CONTRIBUINTE') || t.includes('Nome/Raz')) {
            resultText = t; addLog('Relatório HTML encontrado.', 'success'); break;
          }
        } catch (e) { }
      }
    }

    // S5: Downloaded file on disk
    if ((!resultText || resultText.length < 100) && state.downloadedFile && fs.existsSync(state.downloadedFile)) {
      try {
        const downloadedBuffer = fs.readFileSync(state.downloadedFile);
        const magic = downloadedBuffer.slice(0, 4).toString();
        addLog('Magic header do PDF: ' + magic, magic === '%PDF' ? 'success' : 'error');
        if (magic !== '%PDF') throw new Error('Arquivo capturado não é PDF válido');

        fs.writeFileSync(path.join(__dirname, 'data', 'ultimo-cnd.pdf'), downloadedBuffer);
        addLog('PDF salvo em data/ultimo-cnd.pdf.', 'success');

        addLog('Extraindo texto com extractPdfText.', 'info');
        resultText = await extractPdfText(downloadedBuffer);
        addLog('Texto extraído do PDF com ' + resultText.length + ' caracteres.', resultText.length > 100 ? 'success' : 'error');
      } catch (e) {
        addLog('PDF encontrado, mas parser de PDF falhou. Corrija extractPdfText. Erro: ' + e.message, 'error');
      }
    }

    if (!resultText || resultText.length < 100) {
      addLog('Texto do PDF vazio ou incompleto. Nenhuma estratégia funcionou.', 'error');
    }

    // Step 8
    setStep(8);
    try { fs.writeFileSync(path.join(__dirname, 'data', 'debug-cnd-text.txt'), resultText || '(vazio)', 'utf-8'); } catch (e) { }
    addLog('debug-cnd-text.txt salvo com texto real.', 'info');

    if (!resultText || resultText.trim().length < 100) {
      addLog('ERRO: PDF foi capturado, mas nenhum parser conseguiu extrair texto.', 'error');
      addLog('Verifique data/ultimo-cnd.pdf manualmente.', 'error');
      state.status = 'Erro';
      return;
    }

    addLog('Extraindo dados brutos do relatório CND.', 'info');
    let result = extractDataFromText(resultText, inscricao, 'CND');

    addLog('Limpando campos CND.', 'info');
    // Adaptar chaves temporariamente para o limpador fornecido pelo usuário
    if (result.endereco && !result.rua) result.rua = result.endereco;
    if (result.bloco_apto && !result.blocoApto) result.blocoApto = result.bloco_apto;

    function cleanCndData(data) {
      const cleaned = { ...data };

      // Cidade e estado fixos
      cleaned.cidade = 'Camboriú';
      cleaned.estado = 'SC';

      // Limpar número se vier colado com CEP
      if (cleaned.numero) {
        const cepMatch = cleaned.numero.match(/CEP[:\s]*([0-9]{2}\.?[0-9]{3}-?[0-9]{3})/i);
        if (cepMatch && !cleaned.cep) {
          cleaned.cep = cepMatch[1];
        }

        cleaned.numero = cleaned.numero
          .replace(/CEP[:\s]*[0-9]{2}\.?[0-9]{3}-?[0-9]{3}/i, '')
          .replace(/Cidade:.*/i, '')
          .replace(/Estado:.*/i, '')
          .trim();
      }

      // Limpar bairro se vier colado com cidade/estado
      if (cleaned.bairro) {
        cleaned.bairro = cleaned.bairro
          .replace(/Cidade:.*/i, '')
          .replace(/Estado:.*/i, '')
          .replace(/Camboriú.*/i, '')
          .replace(/SC.*/i, '')
          .trim();
      }

      // Limpar CEP
      if (cleaned.cep) {
        const cepOnly = cleaned.cep.match(/[0-9]{2}\.?[0-9]{3}-?[0-9]{3}/);
        cleaned.cep = cepOnly ? cepOnly[0] : '';
      }

      // Limpar rua se vier com número no final
      if (cleaned.rua) {
        cleaned.rua = cleaned.rua
          .replace(/CEP[:\s]*[0-9]{2}\.?[0-9]{3}-?[0-9]{3}/i, '')
          .replace(/Bairro:.*/i, '')
          .replace(/Cidade:.*/i, '')
          .replace(/Estado:.*/i, '')
          .trim();

        const ruaComNumero = cleaned.rua.match(/^(.*?),\s*(\d+|SN|S\/N)$/i);
        if (ruaComNumero) {
          cleaned.rua = ruaComNumero[1].trim();

          if (!cleaned.numero || cleaned.numero === '-') {
            cleaned.numero = ruaComNumero[2].trim().toUpperCase();
          }
        }
      }

      // Limpar bloco/apto
      if (cleaned.blocoApto) {
        cleaned.blocoApto = cleaned.blocoApto
          .replace(/Bloco\/Apto:/i, '')
          .replace(/Bairro:.*/i, '')
          .replace(/Cidade:.*/i, '')
          .replace(/Estado:.*/i, '')
          .replace(/^\/\s*/, '')
          .trim();
      }

      return cleaned;
    }

    result = cleanCndData(result);
    // Restaurar as chaves pro padrão original para compatibilidade com o resto do sistema
    result.endereco = result.rua || result.endereco;
    result.bloco_apto = result.blocoApto || result.bloco_apto;

    addLog('Cidade definida como Camboriú.', 'info');
    addLog('Estado definido como SC.', 'info');
    if (result.cep) addLog('CEP separado do número.', 'info');
    addLog('Bairro limpo.', 'info');
    addLog('Rua limpa.', 'info');
    addLog('Objeto final limpo para CRM:', 'info');
    addLog(JSON.stringify(result, null, 2), 'info');

    if (result.nome) addLog(`Nome extraído: ${result.nome}.`, 'success');
    if (result.cpf) addLog(`CPF extraído: ${result.cpf}.`, 'success');
    if (result.endereco) addLog(`Rua extraída: ${result.endereco}.`, 'success');
    if (result.numero) addLog(`Número extraído: ${result.numero}.`, 'success');
    if (result.bairro) addLog(`Bairro extraído: ${result.bairro}.`, 'success');
    if (result.cidade) addLog(`Cidade extraída: ${result.cidade}.`, 'success');
    if (result.cep) addLog(`CEP extraído: ${result.cep}.`, 'success');
    if (result.bloco_apto) addLog(`Bloco/Apto extraído: ${result.bloco_apto}.`, 'success');

    addLog('═══ PREVIEW ═══', 'info');
    [['Nome', result.nome], ['CPF/CNPJ', result.cpf], ['Inscrição', result.inscricao], ['Rua', result.endereco], ['Número', result.numero], ['Bairro', result.bairro], ['Cidade', result.cidade], ['CEP', result.cep], ['Bloco/Apto', result.bloco_apto], ['Matrícula', result.matricula], ['Cód.Imóvel', result.codigo_imovel], ['Quadra', result.quadra], ['Lote', result.lote], ['Situação', result.situacao]].forEach(([k, v]) => addLog(`${k}: ${v || '(vazio)'}`, v ? 'success' : 'warning'));
    addLog('═══════════════', 'info');

    state.lastResult = result;

    // Step 9
    setStep(9);
    if (!result.nome || !result.cpf || !result.endereco || !result.numero) {
      addLog('Falha na extração do relatório CND. Nome, CPF, rua ou número vieram vazios. Nada foi salvo no CRM.', 'error');
      addLog('Verifique data/debug-cnd-text.txt para diagnóstico.', 'warning');
      state.status = 'Erro'; setStep(10); return;
    }

    addLog('Validação dos dados principais aprovada.', 'success');
    addLog('Enviando dados completos para CRM.', 'info');

    const crmData = {
      inscricao_imobiliaria: result.inscricao || inscricao,
      nome: result.nome, cpf: result.cpf, endereco: result.endereco,
      bairro: result.bairro || '', logradouro: result.logradouro || result.endereco,
      numero: result.numero, tipo_origem: 'Coleta CND', status_coleta: 'Coletado via CND',
      cep: result.cep || '', cidade: result.cidade || 'Camboriú', estado: result.estado || 'SC',
      blocoApto: result.bloco_apto || '',
      observacoes: [
        result.situacao ? `Situação: ${result.situacao}` : '', result.matricula ? `Matrícula: ${result.matricula}` : '',
        result.codigo_imovel ? `Código Imóvel: ${result.codigo_imovel}` : '', result.quadra ? `Quadra: ${result.quadra}` : '',
        result.lote ? `Lote: ${result.lote}` : '', result.complemento ? `Complemento: ${result.complemento}` : '',
        result.bloco_apto ? `Bloco/Apto: ${result.bloco_apto}` : '', result.cidade ? `Cidade: ${result.cidade}` : '',
        result.cep ? `CEP: ${result.cep}` : '',
      ].filter(x => x).join(' | '),
      dados_brutos: (result.dados_brutos || '').substring(0, 5000), pdf_url: state.downloadedFile || ''
    };

    const saveResult = database.saveContato(crmData);
    if (saveResult.saved) { addLog('Contato salvo no CRM com sucesso.', 'success'); state.lastResult.crmContato = saveResult.contato; }
    else { addLog(`❌ Erro ao salvar: ${saveResult.reason}`, 'error'); }

    setStep(10); state.status = 'Finalizado';
    addLog('═══ Consulta CND finalizada com sucesso! ═══', 'success');

  } catch (err) {
    state.status = 'Erro';
    addLog(`❌ ERRO na etapa ${state.step}: ${err.message}`, 'error');
    addLog('A consulta foi interrompida. Use "Tentar novamente" para continuar na mesma aba sem reiniciar.', 'warning');
  }
}

module.exports = { coletarIPTU, coletarCND, getStatus, getLogs, clearLogs, resolveCaptcha };
