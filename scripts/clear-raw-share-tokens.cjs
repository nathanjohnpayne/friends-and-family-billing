#!/usr/bin/env node
/**
 * Owner-run cleanup for #464 and #747: delete the two stored copies of a usable share
 * link, `rawToken` in shareTokens documents and `settings.invoiceShareUrl` in billing
 * years. The app no longer stores either. See DEPLOYMENT.md § Clear stored raw share tokens.
 *
 *   node scripts/clear-raw-share-tokens.cjs --project <project-id>           # dry run
 *   node scripts/clear-raw-share-tokens.cjs --project <project-id> --apply   # write
 *
 * Prints counts only. A share token opens a member's billing page and a token hash is
 * its document ID, so neither may reach a terminal or a log. Safe to run again.
 */
const path = require('node:path');

const PAGE_SIZE = 200;
const NOT_FOUND = 5; // gRPC status of an update to a document that no longer exists

function fromFunctions(name) {
  return require(require.resolve(name, { paths: [path.join(__dirname, '..', 'functions')] }));
}

/**
 * Walk every document of a query in ID order and delete `field` where it is present.
 * Each write is an update of that one field, so it cannot create a document.
 * @returns {Promise<{ scanned: number, found: number, cleared: number, gone: number }>}
 *   `gone` counts documents deleted by someone else between the read and the write.
 */
async function clearField(source, field, { apply = false, pageSize = PAGE_SIZE, counts = {} } = {}) {
  const { FieldPath, FieldValue } = fromFunctions('firebase-admin/firestore');
  Object.assign(counts, { scanned: 0, found: 0, cleared: 0, gone: 0 });
  const page = source.orderBy(FieldPath.documentId()).select(field).limit(pageSize);
  let last = null;
  for (;;) {
    const snap = await (last ? page.startAfter(last) : page).get();
    const stored = snap.docs.filter((doc) => doc.get(field) !== undefined);
    counts.scanned += snap.docs.length;
    counts.found += stored.length;
    if (apply) {
      const results = await Promise.allSettled(stored.map((doc) => doc.ref.update({ [field]: FieldValue.delete() })));
      let failure = null;
      for (const result of results) {
        if (result.status === 'fulfilled') counts.cleared += 1;
        else if (result.reason?.code === NOT_FOUND) counts.gone += 1;
        else failure = failure || result.reason;
      }
      if (failure) throw failure;
    }
    if (snap.docs.length < pageSize) return counts;
    last = snap.docs[snap.docs.length - 1];
  }
}

/** The raw token of every share link created before #464. */
function clearRawShareTokens(db, options) {
  return clearField(db.collection('shareTokens'), 'rawToken', options);
}

/** The link the Invoicing tab saved before #747, in every user's billing years, archived ones included. */
function clearSavedInvoiceLinks(db, options) {
  return clearField(db.collectionGroup('billingYears'), 'settings.invoiceShareUrl', options);
}

function parseArgs(argv) {
  const options = { project: null, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--apply') options.apply = true;
    else if (argv[i] === '--project' && argv[i + 1] && !argv[i + 1].startsWith('--')) options.project = argv[++i];
    else throw new Error('Unexpected or incomplete argument.');
  }
  if (!options.project) throw new Error('--project is required.');
  return options;
}

/** Firestore errors can name the document, whose ID is a token hash. */
function safeMessage(err) {
  return String((err && err.message) || err).replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]');
}

/** @returns {Promise<number>} the process exit code */
async function main(argv, { connect = connectFirestore, log = console.log, logError = console.error } = {}) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    logError(err.message + '\nUsage: node scripts/clear-raw-share-tokens.cjs --project <project-id> [--apply]');
    return 2;
  }
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  log('Project: ' + options.project + (emulator ? ' (emulator at ' + emulator + ')' : ''));
  log('Mode: ' + (options.apply ? 'apply' : 'dry run, nothing is written'));
  const tokens = {};
  const years = {};
  const report = () => {
    for (const [read, stored, counts] of [
      ['Share tokens read: ', 'With a stored raw token: ', tokens],
      ['Billing years read: ', 'With a saved share link: ', years]
    ]) {
      log(read + (counts.scanned || 0));
      log(stored + (counts.found || 0));
      if (options.apply) {
        log('Cleared: ' + (counts.cleared || 0));
        log('Deleted by someone else meanwhile: ' + (counts.gone || 0));
      }
    }
  };
  try {
    const db = connect(options.project);
    await clearRawShareTokens(db, { apply: options.apply, counts: tokens });
    await clearSavedInvoiceLinks(db, { apply: options.apply, counts: years });
  } catch (err) {
    report();
    logError('Failed before finishing: ' + safeMessage(err));
    return 1;
  }
  report();
  if (!options.apply && tokens.found + years.found > 0) log('Run again with --apply to clear them.');
  return 0;
}

function connectFirestore(projectId) {
  const { initializeApp } = fromFunctions('firebase-admin/app');
  const { getFirestore } = fromFunctions('firebase-admin/firestore');
  return getFirestore(initializeApp({ projectId }, 'clear-raw-share-tokens'));
}

module.exports = { clearRawShareTokens, clearSavedInvoiceLinks, main };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
