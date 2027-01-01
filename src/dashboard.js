import { compareFaces } from './models.js';
import { ApiError, requestApi as api } from './shared/api.js';
import { formatTimestamp } from './shared/dates.js';
import { restoreListFocus, setText } from './shared/dom.js';
import { mergeIdFields } from './id-fields.js';

const get = (id) => document.getElementById(id);
const statuses = {
  created: 'Awaiting applicant', in_progress: 'In progress', processing: 'Processing',
  needs_review: 'Needs review', reviewed: 'Review completed', approved: 'Approved', retry_required: 'Retake requested', expired: 'Expired',
};
const labels = { match: 'Match', different: 'Difference', unreadable: 'Could not read' };
let selected = null;
let workspaceEpoch = 0;
let selectionEpoch = 0;
let reviewDirty = false;
const openRuns = new Set();
let runsInitialized = false;
let refreshController;
let refreshPending = false;
const pollIntervalMs = 30_000;

function path(action = '') {
  return '/v1/checks/' + selected + action;
}

function message(id, value) {
  setText(get(id), value);
}

function clearDetail() {
  get('check-detail').hidden = true;
  get('empty-detail').hidden = false;
  get('invite-link').hidden = true;
  get('invitation-url').value = '';
  get('open-link').removeAttribute('href');
  get('evidence-id').removeAttribute('src');
  get('evidence-id-back').removeAttribute('src');
  get('evidence-selfie').removeAttribute('src');
  get('review-form').reset();
  reviewDirty = false;
  get('runs').replaceChildren();
  for (const id of ['entered','detail-reference','detail-id','face-outcome','face-recheck','review-note','detail-message']) message(id,'');
}

function clearInvitation() {
  get('invite-link').hidden = true;
  get('invitation-url').value = '';
  get('open-link').removeAttribute('href');
}

function showLogin() {
  workspaceEpoch += 1;
  selectionEpoch += 1;
  selected = null;
  clearDetail();
  get('checks').replaceChildren();
  get('operator').hidden = true;
  get('login').hidden = false;
  get('create-form').reset();
  get('login-form').reset();
  setKeyVisibility(false);
  get('operator-key').removeAttribute('aria-invalid');
  message('tenant-name','');
  message('list-message','');
  get('login-title').focus();
}

function setKeyVisibility(visible) {
  get('operator-key').type = visible ? 'text' : 'password';
  const toggle = get('toggle-operator-key');
  toggle.textContent = visible ? 'Hide' : 'Show';
  toggle.setAttribute('aria-label', visible ? 'Hide key' : 'Show key');
  toggle.setAttribute('aria-pressed', String(visible));
}

function drawRuns(runs) {
  if (!runsInitialized) {
    if (runs.length) openRuns.add(runs.at(-1).created_at + ':' + runs.at(-1).kind);
    runsInitialized = true;
  }
  get('runs').replaceChildren(...runs.map((run) => {
    const details = document.createElement('details');
    const runId = run.created_at + ':' + run.kind;
    details.open = openRuns.has(runId);
    details.addEventListener('toggle', () => {
      if (details.open) openRuns.add(runId);
      else openRuns.delete(runId);
    });
    const title = document.createElement('summary');
    const timestamp = formatTimestamp(run.created_at);
    title.textContent = (run.kind === 'initial' ? 'Submission OCR' : 'Secondary OCR') + ' · ' + timestamp;
    const fields = document.createElement('ul');
    for (const field of run.fields) {
      const item = document.createElement('li');
      item.textContent = field.label + ' · ' + labels[field.state] + ' · Entered ' + field.entered + ' · Read ' + (field.extracted || 'Unavailable');
      fields.append(item);
    }
    const visual = { ...(run.structured || {}) };
    for (const field of run.fields) {
      if (!field.extracted) continue;
      const key = /birth/i.test(field.label) ? 'date_of_birth' : /name/i.test(field.label) ? 'full_name' : '';
      if (key) visual[key] = { value: field.extracted, source: 'visual_ocr' };
    }
    const barcode = run.reported_barcode || {};
    const merged = mergeIdFields(visual, barcode);
    const evidence = document.createElement('section');
    evidence.className = 'field-evidence';
    const evidenceTitle = document.createElement('h4');
    evidenceTitle.textContent = 'Field evidence';
    const explanation = document.createElement('p');
    explanation.textContent = 'Barcode values are reported by the applicant’s browser and have not been independently decoded by this server.';
    const comparison = document.createElement('div');
    comparison.className = 'field-comparison';
    for (const [key, field] of Object.entries(merged)) {
      const row = document.createElement('p');
      row.className = 'field-comparison-row';
      const label = key.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
      const ocrValue = visual[key]?.value || 'Unavailable';
      const barcodeValue = barcode[key]?.value || 'Unavailable';
      const outcome = field.status === 'conflict' ? 'Conflict — inspect evidence' : field.status === 'agreement'
        ? 'Values agree; barcode unverified' : barcode[key] ? 'Browser report only' : 'OCR only';
      row.textContent = label + ' · OCR: ' + ocrValue + ' · Browser barcode: ' + barcodeValue + ' · ' + outcome;
      if (field.status === 'conflict') row.classList.add('field-conflict');
      comparison.append(row);
    }
    if (!comparison.childElementCount) {
      const empty = document.createElement('p');
      empty.textContent = 'No structured fields could be extracted.';
      comparison.append(empty);
    }
    evidence.append(evidenceTitle, explanation, comparison);
    const raw = document.createElement('pre');
    raw.textContent = run.extracted_text || 'No text was extracted.';
    details.append(title,fields,evidence,raw);
    return details;
  }));
}

function drawDetail(check) {
  get('empty-detail').hidden = true;
  get('check-detail').hidden = false;
  message('detail-reference',check.customer_reference);
  message('detail-status',statuses[check.status]);
  message('detail-id',check.id);
  get('invite').hidden = check.status !== 'created';
  if (check.status !== 'created') clearInvitation();
  get('waiting').hidden = check.status !== 'in_progress';
  get('evidence').hidden = !check.details;

  if (check.details) {
    message('entered','Entered ' + check.details.full_name + ' · ' + check.details.birth_date);
    message('face-outcome',check.details.client_face ? 'Applicant’s browser comparison · ' + check.details.client_face.detail : 'No browser face result was saved.');
    get('evidence-id').src = path('/photo/document');
  get('evidence-id-back').src = path('/photo/document-back');
    get('evidence-selfie').src = path('/photo/selfie');
  }
  drawRuns(check.runs);
  const secondaryFace = check.face_runs.at(-1);
  message('face-recheck',secondaryFace ? 'Secondary face comparison saved · ' + secondaryFace.result.detail : '');
  get('review-form').hidden = check.status !== 'needs_review' || !check.runs.some((run) => run.kind === 'secondary');
  get('review-result').hidden = !check.review;
  if (check.review) message('review-note',statuses[check.review.decision] + ' · ' + check.review.note);
}

async function refresh(select = selected) {
  if (select !== selected && reviewDirty && !window.confirm('Discard your unsaved review note?')) return;
  refreshController?.abort();
  const controller = new AbortController();
  refreshController = controller;
  refreshPending = true;
  const workspace = workspaceEpoch;
  const selection = ++selectionEpoch;
  if (select !== selected) {
    openRuns.clear();
    runsInitialized = false;
    clearDetail();
    selected = select;
  }
  const [listResult, checkResult] = await Promise.allSettled([
    api('/v1/checks', { signal: controller.signal }),
    select ? api('/v1/checks/' + select, { signal: controller.signal }) : Promise.resolve(null),
  ]);
  if (refreshController === controller) refreshPending = false;
  if (controller.signal.aborted || selection !== selectionEpoch || workspace !== workspaceEpoch) return;
  const check = checkResult.status === 'fulfilled' ? checkResult.value : null;
  if (listResult.status === 'rejected') {
    message('list-message', listResult.reason.message);
    if (check) drawDetail(check);
    return;
  }
  const list = listResult.value;
  const focusedId = document.activeElement?.dataset.checkId;
  const scrollTop = get('checks').scrollTop;
  get('checks').replaceChildren(...list.checks.map((row) => {
    const entry = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'check-row';
    button.dataset.checkId = row.id;
    if (row.id === selected) button.setAttribute('aria-current','true');
    const label = document.createElement('strong');
    label.textContent = row.customer_reference;
    const status = document.createElement('span');
    status.textContent = statuses[row.status];
    button.append(label,status);
    button.addEventListener('click',() => void refresh(row.id).catch((error) => message('list-message',error.message)));
    entry.append(button);
    return entry;
  }));
  restoreListFocus(get('checks'), focusedId, scrollTop);
  message('list-message',list.checks.length ? '' : 'No checks yet.');
  if (check) drawDetail(check);
  if (check && select !== null && focusedId && focusedId !== select) get('detail-title').focus();
  if (checkResult.status === 'rejected') {
    get('empty-detail').hidden = true;
    get('check-detail').hidden = false;
    message('detail-status', checkResult.reason.message);
  }
}

async function showWorkspace(tenant) {
  message('tenant-name',tenant.name);
  get('login').hidden = true;
  get('operator').hidden = false;
  get('tenant-name').focus();
  await refresh();
}

function action(button, form, messageId, handler) {
  const target = form || button;
  target.addEventListener(form ? 'submit' : 'click',async (event) => {
    event.preventDefault();
    const label = button.textContent;
    button.disabled = true;
    if (button.dataset.busyLabel) button.textContent = button.dataset.busyLabel;
    if (form) form.setAttribute('aria-busy','true');
    const workspace = workspaceEpoch;
    const check = selected;
    message(messageId,'');
    try {
      await handler();
    } catch (error) {
      if (workspace === workspaceEpoch && check === selected) {
        message(messageId,error.message);
        if (messageId === 'login-message') {
          get('operator-key').setAttribute('aria-invalid','true');
          get('operator-key').focus();
        }
      }
    } finally {
      button.disabled = false;
      button.textContent = label;
      if (form) form.removeAttribute('aria-busy');
    }
  });
}

const login = get('login-form');
get('toggle-operator-key').addEventListener('click', () => {
  setKeyVisibility(get('operator-key').type === 'password');
  get('operator-key').focus();
});
get('operator-key').addEventListener('input', () => {
  get('operator-key').removeAttribute('aria-invalid');
  message('login-message','');
});
action(login.querySelector('button[type=submit]'),login,'login-message',async () => {
  const tenant = await api('/api/operator',{method:'POST',body:{key:new FormData(login).get('key')}});
  login.reset();
  setKeyVisibility(false);
  await showWorkspace(tenant);
});
action(get('sign-out'),null,'list-message',async () => {
  await api('/api/operator/logout',{method:'POST',body:{}});
  showLogin();
});
const create = get('create-form');
action(create.querySelector('button'),create,'list-message',async () => {
  const workspace = workspaceEpoch;
  const check = await api('/v1/checks',{method:'POST',headers:{'Idempotency-Key':crypto.randomUUID()},body:{customer_reference:new FormData(create).get('reference')}});
  if (workspace !== workspaceEpoch) return;
  create.reset();
  await refresh(check.id);
});
action(get('refresh'),null,'list-message',async () => {
  await refresh();
});
action(get('issue'),null,'detail-message',async () => {
  const check = selected;
  const workspace = workspaceEpoch;
  const invite = await api(path('/invitation'),{method:'POST',body:{}});
  if (selected !== check || workspace !== workspaceEpoch) return;
  let invitationUrl;
  try {
    invitationUrl = new URL(invite.url);
    if (!['http:', 'https:'].includes(invitationUrl.protocol) || invitationUrl.origin !== window.location.origin) throw new Error();
  } catch {
    clearInvitation();
    message('detail-message', 'The invitation link was invalid. Try again.');
    return;
  }
  get('invite-link').hidden = false;
  get('invitation-url').value = invitationUrl.href;
  get('open-link').href = invitationUrl.href;
  message('detail-message','Invitation expires ' + formatTimestamp(invite.expires_at) + '.');
});
action(get('copy'),null,'detail-message',async () => {
  await navigator.clipboard.writeText(get('invitation-url').value);
  message('detail-message','Link copied.');
});
action(get('recheck'),null,'detail-message',async () => {
  const check = selected;
  const workspace = workspaceEpoch;
  message('detail-message','Reading the saved ID photo…');
  await api(path('/rechecks'),{method:'POST',body:{},timeoutMs:120_000});
  if (selected !== check || workspace !== workspaceEpoch) return;
  await refresh(check);
  message('detail-message','Secondary OCR saved.');
});
action(get('compare-evidence'),null,'face-recheck',async () => {
  const check = selected;
  const workspace = workspaceEpoch;
  const source = get('evidence-id');
  const selfie = get('evidence-selfie');
  const [original, portrait] = [new Image(), new Image()];
  original.src = source.src;
  portrait.src = selfie.src;
  await Promise.all([original.decode(),portrait.decode()]);
  const show = (value) => {
    if (selected === check && workspace === workspaceEpoch) message('face-recheck',value);
  };
  show('Loading the face comparison model…');
  const result = await compareFaces(original,portrait,show);
  if (selected !== check || workspace !== workspaceEpoch) return;
  await api('/v1/checks/' + check + '/face-rechecks',{method:'POST',body:{face:result}});
  show('Secondary face comparison saved · ' + result.detail);
});
const review = get('review-form');
review.addEventListener('input', () => { reviewDirty = true; });
action(review.querySelector('button'),review,'detail-message',async () => {
  const check = selected;
  const workspace = workspaceEpoch;
  const data = Object.fromEntries(new FormData(review));
  await api(path('/review'),{method:'POST',body:data});
  if (selected !== check || workspace !== workspaceEpoch) return;
  reviewDirty = false;
  await refresh(check);
  message('detail-message','Decision saved.');
});

try {
  const tenant = await api('/api/operator');
  await showWorkspace(tenant);
} catch (error) {
  if (error instanceof ApiError && error.status === 401) showLogin();
  else {
    get('operator').hidden = true;
    get('login').hidden = false;
    message('login-message', 'Could not reach the server. Try refreshing this page.');
  }
}

setInterval(() => {
  if (!document.hidden && !get('operator').hidden && !refreshPending) {
    void refresh().catch((error) => message('list-message', error.message));
  }
}, pollIntervalMs);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !get('operator').hidden && !refreshPending) {
    void refresh().catch((error) => message('list-message', error.message));
  }
});
