'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WORKSPACE_PREFIX = 'wartune-ultra-test-';

function normalizeSuiteName(suiteName) {
  const normalized = String(suiteName || 'suite')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return normalized || 'suite';
}

function createTestWorkspace(testContext, suiteName) {
  if (!testContext || typeof testContext.after !== 'function') {
    throw new TypeError('createTestWorkspace requires a node:test context with an after() hook');
  }

  const suite = normalizeSuiteName(suiteName);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `${WORKSPACE_PREFIX}${suite}-`));

  testContext.after(() => {
    if (process.env.WARTUNE_KEEP_TEST_ARTIFACTS === '1') {
      fs.writeFileSync(path.join(workspace, '.keep-test-artifacts'), 'preserved by WARTUNE_KEEP_TEST_ARTIFACTS=1\n');
      process.stderr.write(`[test-workspace] preserved ${workspace}\n`);
      return;
    }

    fs.rmSync(workspace, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  return workspace;
}

module.exports = { createTestWorkspace };
