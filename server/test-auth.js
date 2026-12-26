'use strict';

const TEST_PASSWORD = 'LocalTestPassword123!';

async function registerAndLogin(baseUrl, username, password = TEST_PASSWORD) {
  const headers = { 'content-type': 'application/json' };
  const registration = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ username, password }),
  });
  if (!registration.ok && registration.status !== 409) {
    throw new Error(`Test account registration failed (${registration.status}): ${await registration.text()}`);
  }

  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ username, password }),
  });
}

module.exports = { TEST_PASSWORD, registerAndLogin };
