const path = require('path');
const {test, expect, configureExtension, hoverIssueKey, injectContentScript} = require('./helpers/extension-fixtures');
const {popupModel} = require('./helpers/popup');
const {deleteIssueComment, getIssueComments, getLiveIssue, getMentionUsers, jiraApiPattern} = require('./helpers/live-jira-api');
const {ensurePreviewAttachment} = require('./helpers/live-jira-seed');
const {patchJsonResponse} = require('./helpers/jira-route-mocks');
const {buildExtensionConfig, requireJiraTestTarget, replaceIssueKeysOnPage, resolveTargetIssueKeys} = require('./helpers/test-targets');

const TEST_PNG_BYTES = Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0wAAAABJRU5ErkJggg==',
  'base64'
));
const betaScreenshotDir = String(process.env.JHL_CAPTURE_BETA_SCREENSHOTS || '').trim();

function baseConfig(servers, target, overrides = {}) {
  return buildExtensionConfig(servers, {
    customFields: target.mode === 'mock' ? [{fieldId: 'customfield_12345', row: 2}] : [],
    ...overrides,
  }, target);
}

async function openPopup(extensionApp, servers, target) {
  const resolvedTarget = await resolveTargetIssueKeys(target);
  const page = await extensionApp.context.newPage();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin: servers.allowedPage.origin});
  await page.goto(`${servers.allowedPage.origin}/popup-actions`);
  await replaceIssueKeysOnPage(page, [
    {from: 'JRACLOUD-97846', to: resolvedTarget.primaryIssueKey},
    {from: 'JRACLOUD-98123', to: resolvedTarget.secondaryIssueKey},
  ]);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  await hoverIssueKey(page, '#popup-key');
  await expect(page.locator('#_JX_title_link')).toContainText(resolvedTarget.primaryIssueKey);
  return {page, target: resolvedTarget};
}

async function pasteImageIntoTextarea(locator) {
  await locator.evaluate((element, bytes) => {
    const file = new File([new Uint8Array(bytes)], 'paste.png', {type: 'image/png'});
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    const event = typeof ClipboardEvent === 'function'
      ? new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: dataTransfer})
      : new Event('paste', {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'clipboardData', {
      value: dataTransfer,
    });
    Object.defineProperty(event, 'originalEvent', {
      value: {clipboardData: dataTransfer},
    });
    element.dispatchEvent(event);
  }, TEST_PNG_BYTES);
}

async function expectMentionMenuNearTextareaCaret(inputLocator, menuLocator) {
  const [inputBox, menuBox] = await Promise.all([
    inputLocator.boundingBox(),
    menuLocator.boundingBox(),
  ]);

  if (!inputBox || !menuBox) {
    throw new Error('Expected both the textarea and mention menu to have bounding boxes.');
  }

  expect(menuBox.y).toBeGreaterThan(inputBox.y + 8);
  expect(menuBox.y).toBeLessThan(inputBox.y + inputBox.height - 8);
}

test('renders Jira metadata, children, comments, attachments, pull requests, and custom fields', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  if (target.mode === 'mock') {
    await servers.jira.setScenario('editable');
  }
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page, target: resolvedTarget} = await openPopup(extensionApp, servers, target);
  const popup = page.locator('._JX_container');

  if (target.mode === 'mock') {
    await expect(popup).toContainText('Pressing END removes non-command text');
    await expect(popup).toContainText('Medium');
    await expect(popup).toContainText('Sprint 42');
    await expect(popup).toContainText('Customer impact: High');
    await expect(page.locator('[data-content-block="children"]')).toContainText('JRACLOUD-97847');
    await expect(popup).toContainText('Initial comment with a link');
    await expect(popup).toContainText('Fix slash command cursor behavior');
    await expect(page.locator('[data-content-block="children"] ._JX_related_table_user_avatar').first()).toBeVisible();
    await expect(page.locator('[data-content-block="pullRequests"] ._JX_related_table_user_avatar').first()).toBeVisible();
    await expect(page.locator('._JX_thumb').first()).toBeVisible();
  } else {
    const issue = await getLiveIssue(resolvedTarget.primaryIssueKey, resolvedTarget);
    await expect(popup).toContainText(issue.fields.summary);
    if (issue.fields.priority?.name) {
      await expect(popup).toContainText(issue.fields.priority.name);
    }
    if ((issue.renderedFields?.comment?.comments || []).length) {
      await expect(page.locator('._JX_comment').first()).toBeVisible();
    }
    if ((issue.fields.attachment || []).length) {
      await expect(page.locator('._JX_attachment, ._JX_thumb').first()).toBeVisible();
    }
  }
  await page.close();
});

test('accepts paginated Jira project responses during popup startup @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Project list response-shape coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/project(?:\\?.*)?$', payload => ({
    isLast: true,
    maxResults: Array.isArray(payload) ? payload.length : 0,
    startAt: 0,
    total: Array.isArray(payload) ? payload.length : 0,
    values: payload,
  }));
  await configureExtension(optionsPage, baseConfig(servers, target));

  const resolvedTarget = await resolveTargetIssueKeys(target);
  const page = await extensionApp.context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => {
    pageErrors.push(error?.message || String(error));
  });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin: servers.allowedPage.origin});
  await page.goto(`${servers.allowedPage.origin}/popup-actions`);
  await replaceIssueKeysOnPage(page, [
    {from: 'JRACLOUD-97846', to: resolvedTarget.primaryIssueKey},
    {from: 'JRACLOUD-98123', to: resolvedTarget.secondaryIssueKey},
  ]);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  await hoverIssueKey(page, '#popup-key');
  await expect(page.locator('._JX_container')).toContainText(resolvedTarget.primaryIssueKey);
  expect(pageErrors).toEqual([]);
  await page.close();
});

test('clamps a long popup title to two lines and keeps the full summary in the hover title @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Title length is controlled in mocked mode only.');

  const longSummary = 'Telefon / Dialer pozivi: dvoklik na poziv iz liste za pozivanje ne otvara prozor "Uredi Dialer poziv" '
    + '(TypeError: Cannot read properties of undefined (reading \'processed\')) and keeps going well past two lines of text';
  await patchJsonResponse(extensionApp.context, target.instanceUrl, '/rest/api/2/issue/[^/?]+\\?fields=.*expand=renderedFields', payload => ({
    ...payload,
    fields: {...payload.fields, summary: longSummary},
  }));
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const titleLink = page.locator('#_JX_title_link');
  await expect(titleLink).toContainText('Telefon / Dialer pozivi');
  await expect(titleLink).toHaveAttribute('title', new RegExp('keeps going well past two lines'));

  const metrics = await titleLink.evaluate(node => ({
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
    lineHeight: parseFloat(getComputedStyle(node).lineHeight),
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  expect(Math.round(metrics.clientHeight / metrics.lineHeight)).toBe(2);

  await page.close();
});

test('shows issue-key loading feedback beside the pointer until Jira data is ready @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Initial loading feedback is deterministic in mocked mode only.');
  await servers.jira.setScenario('editable');

  let releaseIssueRequest;
  const issueRequestGate = new Promise(resolve => {
    releaseIssueRequest = resolve;
  });
  await patchJsonResponse(
    extensionApp.context,
    target.instanceUrl,
    `/rest/api/2/issue/${target.primaryIssueKey}\\?[^#]+$`,
    async payload => {
      await issueRequestGate;
      return payload;
    }
  );
  await configureExtension(optionsPage, baseConfig(servers, target));

  const page = await extensionApp.context.newPage();
  await page.goto(`${servers.allowedPage.origin}/popup-actions`);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  const marker = page.locator('#popup-key');
  await marker.hover();

  const loading = page.getByTestId('jira-popup-loading');
  try {
    await expect(loading).toBeVisible();
    await expect(loading).toContainText(`Loading ${target.primaryIssueKey}`);
    await expect(loading.locator('._JX_loading_spinner')).toBeVisible();
    await expect.poll(() => loading.locator('._JX_loading_spinner').evaluate(node => {
      const style = getComputedStyle(node);
      return {name: style.animationName, duration: style.animationDuration, playState: style.animationPlayState};
    })).toEqual({name: '_JX_loading_spin', duration: '0.75s', playState: 'running'});
    const [markerBox, loadingBox] = await Promise.all([marker.boundingBox(), loading.boundingBox()]);
    expect(markerBox).not.toBeNull();
    expect(loadingBox).not.toBeNull();
    expect(loadingBox.x).toBeGreaterThan(markerBox.x);
    expect(loadingBox.y).toBeGreaterThan(markerBox.y);
    if (betaScreenshotDir) {
      await page.screenshot({path: path.join(betaScreenshotDir, 'popup-loading-hover.png')});
    }
  } finally {
    releaseIssueRequest();
  }
  await expect(page.getByTestId('jira-popup-loading')).toHaveCount(0);
  await expect(page.locator('#_JX_title_link')).toContainText(target.primaryIssueKey);
  await page.close();
});

test('opens and pins QuickView instead of navigating on a plain issue-link click when enabled @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Click interception is deterministic in mocked mode only.');
  await servers.jira.setScenario('editable');

  let releaseIssueRequest;
  const issueRequestGate = new Promise(resolve => {
    releaseIssueRequest = resolve;
  });
  await patchJsonResponse(
    extensionApp.context,
    target.instanceUrl,
    `/rest/api/2/issue/${target.primaryIssueKey}\\?[^#]+$`,
    async payload => {
      await issueRequestGate;
      return payload;
    }
  );
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: true,
    hoverActivationMode: 'off',
    hoverModifierKey: 'any',
  }));

  const page = await extensionApp.context.newPage();
  await page.goto(`${servers.allowedPage.origin}/`);
  await page.locator('#issue-link a').evaluate((link, href) => {
    link.href = href;
    link.style.position = 'fixed';
    link.style.right = '0px';
    link.style.bottom = '0px';
  }, `${target.instanceUrl}/browse/${target.primaryIssueKey}`);
  await injectContentScript(extensionApp, page);
  const originalUrl = page.url();
  await page.locator('#issue-link a').click();

  const loading = page.getByTestId('jira-popup-loading');
  try {
    await expect(loading).toContainText(`Loading ${target.primaryIssueKey}`);
    expect(page.url()).toBe(originalUrl);
    if (betaScreenshotDir) {
      await page.screenshot({path: path.join(betaScreenshotDir, 'popup-loading-click.png')});
    }
  } finally {
    releaseIssueRequest();
  }
  await expect(page.locator('#_JX_title_link')).toContainText(target.primaryIssueKey);
  await expect(page.locator('._JX_container')).toHaveClass(/container-pinned/);
  const popupBox = await page.locator('._JX_container').boundingBox();
  const viewport = page.viewportSize();
  expect(popupBox).not.toBeNull();
  expect(popupBox.x).toBeGreaterThanOrEqual(0);
  expect(popupBox.y).toBeGreaterThanOrEqual(0);
  expect(popupBox.x + popupBox.width).toBeLessThanOrEqual(viewport.width);
  expect(popupBox.y + popupBox.height).toBeLessThanOrEqual(viewport.height);
  expect(page.url()).toBe(originalUrl);
  await page.close();
});

test('leaves Jira issue-link navigation native when click interception is disabled @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Click navigation is deterministic in mocked mode only.');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: false,
    hoverActivationMode: 'off',
  }));

  const page = await extensionApp.context.newPage();
  await page.goto(`${servers.allowedPage.origin}/`);
  const targetUrl = `${target.instanceUrl}/browse/${target.primaryIssueKey}`;
  await page.locator('#issue-link a').evaluate((link, href) => {
    link.href = href;
  }, targetUrl);
  await injectContentScript(extensionApp, page);
  await page.locator('#issue-link a').click();

  await expect(page).toHaveURL(targetUrl);
  await expect(page.locator('#_JX_title_link')).toHaveCount(0);
  await page.close();
});

test('leaves modifier-click native even when click interception is enabled @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Modifier-click handling is deterministic in mocked mode only.');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: true,
    hoverActivationMode: 'off',
  }));

  const page = await extensionApp.context.newPage();
  await page.goto(`${servers.allowedPage.origin}/`);
  await page.locator('#issue-link a').evaluate((link, href) => {
    link.href = href;
  }, `${target.instanceUrl}/browse/${target.primaryIssueKey}`);
  await injectContentScript(extensionApp, page);

  const wasPreventedBeforePageHandler = await page.locator('#issue-link a').evaluate(link => new Promise(resolve => {
    link.addEventListener('click', event => {
      resolve(event.defaultPrevented);
      event.preventDefault();
    }, {once: true});
    link.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    }));
  }));

  expect(wasPreventedBeforePageHandler).toBe(false);
  await expect(page.locator('#_JX_title_link')).toHaveCount(0);
  await page.close();
});

test('ignores Jira action links that resolve to the currently displayed issue @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Jira action-link interception is deterministic in mocked mode only.');
  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: true,
    hoverActivationMode: 'off',
    domains: [target.instanceUrl],
  }));

  const page = await extensionApp.context.newPage();
  await page.goto(`${target.instanceUrl}/browse/${target.primaryIssueKey}?jql=project%20%3D%20TEST`);
  await page.evaluate(issueKey => {
    const cancel = document.createElement('a');
    cancel.id = 'fragment-action';
    cancel.href = '#comment-editor';
    cancel.textContent = 'Cancel';
    document.body.appendChild(cancel);
    const link = document.createElement('a');
    link.id = 'same-issue-action';
    link.href = `/browse/${issueKey}?jql=project%20%3D%20TEST&view=list`;
    link.textContent = 'List View';
    document.body.appendChild(link);
  }, target.primaryIssueKey);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  await page.waitForTimeout(500);

  await page.locator('#fragment-action').click();
  await expect(page).toHaveURL(/#comment-editor$/);
  await expect(page.locator('#_JX_title_link')).toHaveCount(0);
  await page.locator('#same-issue-action').click();
  await expect(page).toHaveURL(/(?:\?|&)view=list(?:&|$)/);
  await expect(page.locator('#_JX_title_link')).toHaveCount(0);
  await page.close();
});

test('opens QuickView from a plain link to the issue already on screen @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Jira same-issue click interception is deterministic in mocked mode only.');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: true,
    hoverActivationMode: 'off',
    domains: [target.instanceUrl],
  }));

  const page = await extensionApp.context.newPage();
  await page.goto(`${target.instanceUrl}/browse/${target.primaryIssueKey}`);
  await page.evaluate(issueKey => {
    const link = document.createElement('a');
    link.id = 'breadcrumb-key';
    link.href = `/browse/${issueKey}`;
    link.textContent = issueKey;
    document.body.appendChild(link);
  }, target.primaryIssueKey);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  const issueUrl = page.url();

  await page.locator('#breadcrumb-key').click();

  await expect(page.locator('#_JX_title_link')).toContainText(target.primaryIssueKey);
  expect(page.url()).toBe(issueUrl);
  await page.close();
});

test('opens QuickView from a Jira board card key link marked role=button @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Jira board click interception is deterministic in mocked mode only.');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: true,
    hoverActivationMode: 'off',
    domains: [target.instanceUrl],
  }));

  const page = await extensionApp.context.newPage();
  await page.goto(`${target.instanceUrl}/browse/${target.primaryIssueKey}`);
  await page.evaluate(issueKey => {
    // Jira Data Center board cards render the key as <a role="button" class="js-key-link">.
    history.replaceState(null, '', '/secure/RapidBoard.jspa?rapidView=1');
    const card = document.createElement('div');
    card.className = 'ghx-issue js-issue';
    card.setAttribute('role', 'listitem');
    card.innerHTML = `<div class="ghx-key"><a id="board-card-key" role="button" class="js-key-link ghx-key-link" href="/browse/${issueKey}">${issueKey}</a></div>`;
    document.body.appendChild(card);
  }, target.primaryIssueKey);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  const boardUrl = page.url();

  await page.locator('#board-card-key').click();

  await expect(page.locator('#_JX_title_link')).toContainText(target.primaryIssueKey);
  expect(page.url()).toBe(boardUrl);
  await page.close();
});

test('leaves Jira board detail-panel tab links to the selected issue native @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Jira board click interception is deterministic in mocked mode only.');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: true,
    hoverActivationMode: 'off',
    domains: [target.instanceUrl],
  }));

  const page = await extensionApp.context.newPage();
  await page.goto(`${target.instanceUrl}/browse/${target.primaryIssueKey}`);
  await page.evaluate(issueKey => {
    // The board detail panel shows selectedIssue; its activity tabs link back to that issue.
    history.replaceState(null, '', `/secure/RapidBoard.jspa?rapidView=1&view=detail&selectedIssue=${issueKey}`);
    const tab = document.createElement('a');
    tab.id = 'detail-tab-link';
    tab.className = 'ajax-activity-content';
    tab.href = `/browse/${issueKey}?page=com.atlassian.jira.plugin.system.issuetabpanels:changehistory-tabpanel`;
    tab.textContent = 'History';
    document.body.appendChild(tab);
  }, target.primaryIssueKey);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);

  await page.locator('#detail-tab-link').click();

  await expect(page).toHaveURL(/changehistory-tabpanel/);
  await expect(page.locator('#_JX_title_link')).toHaveCount(0);
  await page.close();
});

test('opens QuickView on load from a Jira issue URL ending in #quickview, then drops the hash @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Opening from the #quickview hash is deterministic in mocked mode only.');
  await servers.jira.setScenario('editable');
  // Neither hover nor click activation is needed: the hash alone opens it.
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: false,
    hoverActivationMode: 'off',
    domains: [target.instanceUrl],
  }));

  const page = await extensionApp.context.newPage();
  const issueUrl = `${target.instanceUrl}/browse/${target.primaryIssueKey}?filter=-1`;
  await page.goto(`${issueUrl}#quickview`);
  await injectContentScript(extensionApp, page);

  await expect(page.locator('#_JX_title_link')).toContainText(target.primaryIssueKey);
  await expect(page.locator('._JX_container')).toHaveClass(/container-pinned/);
  expect(page.url()).toBe(issueUrl);
  // Nothing was pointed at, so the popup sits in the middle of the viewport;
  // one taller than the viewport keeps to its top margin.
  const viewport = page.viewportSize();
  await expect.poll(async () => {
    const box = await page.locator('._JX_container').boundingBox();
    const offCenterX = Math.abs(box.x + box.width / 2 - viewport.width / 2);
    const offCenterY = box.height < viewport.height - 16
      ? Math.abs(box.y + box.height / 2 - viewport.height / 2)
      : Math.abs(box.y - 8);
    return {offCenterX: Math.round(offCenterX), offCenterY: Math.round(offCenterY)};
  }).toEqual({offCenterX: 0, offCenterY: 0});
  if (betaScreenshotDir) {
    await page.screenshot({path: path.join(betaScreenshotDir, 'popup-open-from-quickview-hash.png')});
  }

  // The hash is gone, so a reload shows the plain issue page.
  await page.reload();
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  await page.waitForTimeout(500);
  await expect(page.locator('#_JX_title_link')).toHaveCount(0);
  expect(page.url()).toBe(issueUrl);
  await page.close();
});

test('ignores #quickview outside the Jira instance and any other hash on Jira @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'Opening from the #quickview hash is deterministic in mocked mode only.');
  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    openQuickViewOnClick: false,
    hoverActivationMode: 'off',
    domains: [servers.allowedPage.origin, target.instanceUrl],
  }));

  // A Jira-shaped issue path with the exact hash, but on another origin.
  const otherPage = await extensionApp.context.newPage();
  await otherPage.goto(`${servers.allowedPage.origin}/`);
  await otherPage.evaluate(issueKey => {
    history.replaceState(null, '', `/browse/${issueKey}#quickview`);
  }, target.primaryIssueKey);
  await injectContentScript(extensionApp, otherPage);
  await expect.poll(async () => otherPage.locator('._JX_container').count()).toBe(1);

  // The Jira instance's own issue page, with a hash that only starts with "quickview".
  const jiraPage = await extensionApp.context.newPage();
  await jiraPage.goto(`${target.instanceUrl}/browse/${target.primaryIssueKey}#quickview-later`);
  await injectContentScript(extensionApp, jiraPage);
  await expect.poll(async () => jiraPage.locator('._JX_container').count()).toBe(1);

  await jiraPage.waitForTimeout(500);
  await expect(otherPage.locator('._JX_container')).toBeEmpty();
  await expect(jiraPage.locator('._JX_container')).toBeEmpty();
  expect(new URL(otherPage.url()).hash).toBe('#quickview');
  expect(new URL(jiraPage.url()).hash).toBe('#quickview-later');
  await otherPage.close();
  await jiraPage.close();
});

test('shows the Children block above pull requests and sorts it from the column headers @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Child table ordering and sorting are deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const blockOrder = await page.locator('._JX_content_blocks [data-content-block]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-content-block')));
  expect(blockOrder.indexOf('children')).toBeGreaterThanOrEqual(0);
  expect(blockOrder.indexOf('pullRequests')).toBeGreaterThanOrEqual(0);
  expect(blockOrder.indexOf('children')).toBeLessThan(blockOrder.indexOf('pullRequests'));

  const childrenJqlLink = page.getByTestId('jira-popup-children-jql-link');
  await expect(childrenJqlLink).toBeVisible();
  await expect(childrenJqlLink).toHaveText('View all in Jira');
  await expect(childrenJqlLink).toHaveAttribute('target', '_blank');
  const childrenJqlUrl = new URL(await childrenJqlLink.getAttribute('href'));
  expect(childrenJqlUrl.pathname).toBe('/issues/');
  expect(childrenJqlUrl.searchParams.get('jql')).toBe('parent = "JRACLOUD-97846"');

  const childLinks = page.locator('[data-content-block="children"] tbody tr td:nth-child(2) a');
  await expect(childLinks).toHaveText([
    '[JRACLOUD-97847] Stabilize slash command parsing in multiline editor fields',
    '[JRACLOUD-97848] Handle caret edge cases for slash commands inside nested blocks',
    '[JRACLOUD-97849] Audit mention command interactions around END key handling',
  ]);

  await page.locator('button._JX_children_sort[data-sort-column="status"]').click();
  await expect(childLinks).toHaveText([
    '[JRACLOUD-97849] Audit mention command interactions around END key handling',
    '[JRACLOUD-97847] Stabilize slash command parsing in multiline editor fields',
    '[JRACLOUD-97848] Handle caret edge cases for slash commands inside nested blocks',
  ]);

  await page.locator('button._JX_children_sort[data-sort-column="status"]').click();
  await expect(childLinks).toHaveText([
    '[JRACLOUD-97848] Handle caret edge cases for slash commands inside nested blocks',
    '[JRACLOUD-97847] Stabilize slash command parsing in multiline editor fields',
    '[JRACLOUD-97849] Audit mention command interactions around END key handling',
  ]);

  const screenshotPath = String(process.env.JHL_CAPTURE_CHILDREN_JQL_SCREENSHOT || '').trim();
  if (screenshotPath) {
    await page.locator('[data-content-block="children"]').screenshot({path: screenshotPath});
  }

  await page.close();
});

test('links Epic children with the Jira Data Center Epic Link JQL fallback @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Epic Link fallback coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('epic-link-children');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const childrenJqlLink = page.getByTestId('jira-popup-children-jql-link');
  await expect(childrenJqlLink).toBeVisible();
  const childrenJqlUrl = new URL(await childrenJqlLink.getAttribute('href'));
  expect(childrenJqlUrl.searchParams.get('jql')).toBe('cf[10014] = "JRACLOUD-97846"');

  await page.close();
});

test('sorts the Pull Requests block from the column headers @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Pull request table sorting is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const prLinks = page.locator('[data-content-block="pullRequests"] tbody tr ._JX_pr_id');

  await expect(prLinks).toHaveText([
    '#1', '#2', '#3',
  ]);

  await page.locator('button._JX_pr_sort[data-sort-column="author"]').click();
  await expect(prLinks).toHaveText([
    '#2', '#3', '#1',
  ]);

  await page.locator('button._JX_pr_sort[data-sort-column="author"]').click();
  await expect(prLinks).toHaveText([
    '#1', '#3', '#2',
  ]);

  await page.close();
});

test('shows compact GitLab PR details, signals, and chronological sorting @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  await servers.jira.setScenario('pr-gitlab');
  await configureExtension(optionsPage, baseConfig(servers, target));
  const {page} = await openPopup(extensionApp, servers, target);
  // Outlook's dark mode forces every [role="tooltip"] text color with !important.
  await page.addStyleTag({content: 'body.owa-dark-fix [role="tooltip"] { color: rgb(200, 200, 200) !important; }'});
  await page.evaluate(() => document.body.classList.add('owa-dark-fix'));
  const hostColoredLines = () => page.getByRole('tooltip').locator('span').evaluateAll(spans =>
    spans.filter(span => getComputedStyle(span).color === 'rgb(200, 200, 200)').length);
  const block = page.locator('[data-content-block="pullRequests"]');
  const rows = block.locator('tbody tr');
  await expect(block.locator('thead th')).toHaveText(['Title', 'Author', 'Branch', 'Status', 'Signals', 'Updated']);
  await expect(rows.locator('._JX_pr_id')).toHaveText(['!1', '!2', '!3', '!4']);
  await expect(rows.first().locator('._JX_pr_title')).toHaveText('!1 Fix slash command cursor behavior');
  await expect(rows.first().locator('._JX_related_table_user_name')).toHaveText('Morgan A.');
  await expect(rows.first().locator('._JX_related_table_user')).toHaveAttribute('title', 'Author: Morgan Agent');
  await expect(rows.first().locator('td').nth(2)).toHaveText('fix/slash-command-end-key → main');
  await expect(rows.nth(1).locator('td').nth(2)).toHaveText('fix/slash-command-end-key → release/2.9');
  expect(await rows.first().locator('._JX_pr_title').evaluate(node => getComputedStyle(node).webkitLineClamp)).toBe('2');

  // A title whose text is fully visible keeps the browser's own tooltip.
  const author = rows.first().locator('._JX_related_table_user');
  const titleTooltip = page.getByTestId('jira-popup-tooltip');
  await author.hover();
  await page.waitForTimeout(600);
  await expect(titleTooltip).toHaveCount(0);
  await expect(author).toHaveAttribute('title', 'Author: Morgan Agent');

  // Cut-off text gets the styled tooltip, with the browser's own suppressed.
  const branch = rows.first().locator('._JX_pr_branch');
  expect(await branch.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await branch.hover();
  await expect(titleTooltip).toBeVisible();
  await expect(titleTooltip.locator('span')).toHaveText(['Source: fix/slash-command-end-key', 'Target: main']);
  await expect(branch).not.toHaveAttribute('title');
  expect(await hostColoredLines()).toBe(0);
  await block.locator('._JX_section_title span').first().hover();
  await expect(titleTooltip).toBeHidden();
  await expect(branch).toHaveAttribute('title', 'Source: fix/slash-command-end-key\nTarget: main');
  await expect(rows.first().getByLabel('3 unresolved review threads')).toBeVisible();
  await expect(rows.first().getByLabel('CI failed on the current revision')).toBeVisible();
  await expect(rows.first().getByLabel('Merge conflicts detected')).toBeVisible();
  await expect(rows.first().getByLabel('2 approvals', {exact: true})).toBeVisible();
  await rows.first().getByLabel('2 approvals', {exact: true}).focus();
  await expect(page.getByRole('tooltip')).toContainText('Alex Reviewer (@alex)');
  await expect(page.getByRole('tooltip')).toContainText('Casey Commenter (@casey)');
  await expect(page.getByRole('tooltip')).toContainText('do not imply this PR is ready to merge');
  expect(await hostColoredLines()).toBe(0);

  await rows.first().locator('td:first-child a').focus();
  await expect(page.getByRole('tooltip').locator('span').first()).toHaveText('Fix slash command cursor behavior');
  await expect(page.getByRole('tooltip')).toContainText('fix/slash-command-end-key → main');
  expect(await hostColoredLines()).toBe(0);
  await page.keyboard.press('Escape');
  await expect(block).toBeVisible();
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  await page.locator('._JX_container').focus();
  await rows.first().getByLabel('2 approvals', {exact: true}).hover();
  await expect(page.getByRole('tooltip')).toContainText('Alex Reviewer');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(block).toBeVisible();

  await rows.nth(1).locator('._JX_pr_time').focus();
  await expect(page.getByRole('tooltip')).toContainText('Merged by Alex Reviewer');
  await page.keyboard.press('Escape');
  await block.getByRole('button', {name: /Sort by last update oldest first/i}).click();
  await expect(rows.locator('._JX_pr_id')).toHaveText(['!3', '!2', '!1', '!4']);
  await block.getByRole('button', {name: /Sort by last update newest first/i}).click();
  await expect(rows.locator('._JX_pr_id')).toHaveText(['!1', '!2', '!3', '!4']);
  await page.close();
});

test('retains Jira PRs when GitLab authentication is unavailable @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  await servers.jira.setScenario('pr-gitlab-auth-fails');
  await configureExtension(optionsPage, baseConfig(servers, target));
  const {page} = await openPopup(extensionApp, servers, target);
  const block = page.locator('[data-content-block="pullRequests"]');
  await expect(block.locator('tbody tr')).toHaveCount(4);
  await expect(block.getByRole('button', {name: /Retry GitLab/})).toBeVisible();
  await expect(block.locator('._JX_pr_signal_success')).toHaveCount(0);
  await expect(block).toContainText('Morgan A.');
  await servers.jira.setScenario('pr-gitlab');
  await block.getByRole('button', {name: /Retry GitLab/}).click();
  await expect(block.getByRole('button', {name: /Retry GitLab/})).toHaveCount(0);
  await expect(block.getByLabel('2 approvals', {exact: true}).first()).toBeVisible();
  await expect(block.getByLabel('Merge conflicts detected')).toBeVisible();
  await page.close();
});

test('GitLab enrichment respects host permission without widening Jira transport @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  await configureExtension(optionsPage, baseConfig(servers, target));
  const worker = extensionApp.context.serviceWorkers()[0];
  await worker.evaluate(() => {
    globalThis.gitlabPermissionTest = {contains: chrome.permissions.contains, fetch: globalThis.fetch, requests: 0};
    chrome.permissions.contains = (_details, callback) => callback(false);
    globalThis.fetch = (...args) => {
      if (String(args[0]).startsWith('https://gitlab.example/')) globalThis.gitlabPermissionTest.requests += 1;
      return globalThis.gitlabPermissionTest.fetch(...args);
    };
  });
  try {
    const responses = await optionsPage.evaluate(async () => {
      return Promise.all([
        chrome.runtime.sendMessage({action: 'getGitLabPullRequest', url: 'https://gitlab.example/group/repo/-/merge_requests/1'}),
        chrome.runtime.sendMessage({action: 'getGitLabPullRequest', url: 'https://gitlab.example/api/v4/users'}),
        chrome.runtime.sendMessage({action: 'get', url: 'https://gitlab.example/api/v4/users'}),
      ]);
    });
    expect(responses[0].result.status).toBe('permission-required');
    expect(responses[1].error).toBe('Invalid GitLab merge request URL');
    expect(responses[2].error).toBe('URL is outside configured Jira instance');
    expect(await worker.evaluate(() => globalThis.gitlabPermissionTest.requests)).toBe(0);
  } finally {
    await worker.evaluate(() => {
      chrome.permissions.contains = globalThis.gitlabPermissionTest.contains;
      globalThis.fetch = globalThis.gitlabPermissionTest.fetch;
      delete globalThis.gitlabPermissionTest;
    });
  }
});

test('sorts comments from the popup header and persists the preference across popup sessions @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Comment sorting is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const commentAuthors = page.locator('[data-content-block="comments"] ._JX_comment_author');
  const commentSortToggle = page.getByTestId('jira-popup-comment-sort-toggle');

  await expect(commentSortToggle).toContainText('Oldest first');
  await expect(commentAuthors).toHaveText([
    'Alex Reviewer',
    'Casey Commenter',
  ]);

  await commentSortToggle.click();

  await expect(commentSortToggle).toContainText('Newest first');
  await expect(commentAuthors).toHaveText([
    'Casey Commenter',
    'Alex Reviewer',
  ]);

  const storedSortOrder = await optionsPage.evaluate(async () => {
    const result = await chrome.storage.local.get(['jqv.commentSortOrder']);
    return result['jqv.commentSortOrder'];
  });
  expect(storedSortOrder).toBe('newest');

  await page.close();

  const reopened = await openPopup(extensionApp, servers, target);
  await expect(reopened.page.getByTestId('jira-popup-comment-sort-toggle')).toContainText('Newest first');
  await expect(reopened.page.locator('[data-content-block="comments"] ._JX_comment_author')).toHaveText([
    'Casey Commenter',
    'Alex Reviewer',
  ]);

  await reopened.page.close();
});

test('hides the Children block when the current issue has no immediate children @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Empty child coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('child-issues-empty');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  await expect(page.locator('[data-content-block="children"]')).toHaveCount(0);
  await expect(page.locator('[data-content-block="pullRequests"]')).toHaveCount(1);
  await page.close();
});

test('keeps editable custom fields visible when they are currently empty @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Empty custom field placeholder coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^?]+\\?fields=[^#]+$', payload => ({
    ...payload,
    names: {
      ...payload.names,
      customfield_22222: 'Customer Tier',
    },
    fields: {
      ...payload.fields,
      customfield_22222: null,
    },
  }));
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^/]+/editmeta(?:\\?.*)?$', payload => ({
    ...payload,
    fields: {
      ...payload.fields,
      customfield_22222: {
        required: false,
        name: 'Customer Tier',
        key: 'customfield_22222',
        schema: {
          type: 'option',
          custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
        },
        operations: ['set'],
        allowedValues: [
          {id: '20001', value: 'Gold'},
          {id: '20002', value: 'Silver'},
        ],
      },
    },
  }));
  await configureExtension(optionsPage, buildExtensionConfig(servers, {
    customFields: [{fieldId: 'customfield_22222', row: 2}],
  }, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);

  await expect(popup.root).toContainText('Customer Tier: --');
  await expect(page.locator('button[data-field-key="customfield_22222"]')).toBeVisible();

  await page.close();
});

test('clears a selected single-value custom field @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Custom field clearing is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  let customFieldCleared = false;
  const customFieldUpdatePayloads = [];
  extensionApp.context.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== 'PUT' || !/^\/rest\/api\/2\/issue\/[^/]+$/.test(pathname)) {
      return;
    }
    const payload = request.postDataJSON();
    if (Object.prototype.hasOwnProperty.call(payload?.fields || {}, 'customfield_22222')) {
      customFieldUpdatePayloads.push(payload);
      customFieldCleared = payload.fields.customfield_22222 === null;
    }
  });
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^?]+\\?fields=[^#]+$', payload => ({
    ...payload,
    names: {
      ...payload.names,
      customfield_22222: 'Customer Tier',
    },
    fields: {
      ...payload.fields,
      customfield_22222: customFieldCleared ? null : {id: '20001', value: 'Gold'},
    },
  }));
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^/]+/editmeta(?:\\?.*)?$', payload => ({
    ...payload,
    fields: {
      ...payload.fields,
      customfield_22222: {
        required: false,
        name: 'Customer Tier',
        key: 'customfield_22222',
        schema: {
          type: 'option',
          custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
        },
        operations: ['set'],
        allowedValues: [
          {id: '20001', value: 'Gold'},
          {id: '20002', value: 'Silver'},
        ],
      },
    },
  }));
  await configureExtension(optionsPage, buildExtensionConfig(servers, {
    customFields: [{fieldId: 'customfield_22222', row: 2}],
  }, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);

  await expect(popup.root).toContainText('Customer Tier: Gold');
  await popup.editButton('customfield_22222').click();
  const clearOption = popup.editOptions('customfield_22222').filter({hasText: 'Clear Customer Tier'});
  await expect(clearOption).toBeVisible();
  await clearOption.click();

  await expect.poll(() => customFieldUpdatePayloads.length).toBe(1);
  expect(customFieldUpdatePayloads[0].fields.customfield_22222).toBeNull();
  await expect(popup.root).toContainText('Customer Tier: --');
  await page.close();
});

test('supports search-based editing for user picker custom fields @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'User-picker custom field coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^?]+(?:\\?.*)?$', payload => ({
    ...payload,
    names: {
      ...payload.names,
      customfield_54321: 'Approver',
    },
    fields: {
      ...payload.fields,
      customfield_54321: null,
    },
  }));
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^/]+/editmeta(?:\\?.*)?$', payload => ({
    ...payload,
    fields: {
      ...payload.fields,
      customfield_54321: {
        required: false,
        name: 'Approver',
        key: 'customfield_54321',
        schema: {
          type: 'user',
          custom: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker',
        },
        operations: ['set'],
      },
    },
  }));
  await configureExtension(optionsPage, buildExtensionConfig(servers, {
    customFields: [{fieldId: 'customfield_54321', row: 2}],
  }, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);

  await expect(popup.root).toContainText('Approver: --');
  await page.locator('button[data-field-key="customfield_54321"]').click();
  await page.locator('input[data-field-key="customfield_54321"]').fill('Alex');
  const alexOption = page.locator('button[data-field-key="customfield_54321"]').filter({hasText: 'Alex Reviewer'}).first();
  await expect(alexOption).toBeVisible();

  await page.close();
});

test('renders text custom fields with a plain prefilled input instead of select-style search UI @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Text custom field coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^?]+\\?fields=[^#]+$', (payload, request) => {
    if (request.method() !== 'GET') {
      return payload;
    }
    return {
      ...payload,
      names: {
        ...payload.names,
        customfield_12345: 'CustomTextField',
      },
      fields: {
        ...payload.fields,
        customfield_12345: payload.fields?.customfield_12345 === 'Customer impact: High'
          ? 'Sun is shining!'
          : payload.fields?.customfield_12345,
      },
    };
  });
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^/]+/editmeta(?:\\?.*)?$', (payload, request) => {
    if (request.method() !== 'GET') {
      return payload;
    }
    return {
      ...payload,
      fields: {
        ...payload.fields,
        customfield_12345: {
          required: false,
          name: 'CustomTextField',
          key: 'customfield_12345',
          schema: {
            type: 'string',
            custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield',
          },
          operations: ['set'],
        },
      },
    };
  });
  await configureExtension(optionsPage, buildExtensionConfig(servers, {
    customFields: [{fieldId: 'customfield_12345', row: 2}],
  }, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);

  await expect(popup.root).toContainText('CustomTextField: Sun is shining!');
  await page.locator('button[data-field-key="customfield_12345"]').click();

  const input = page.locator('input[data-field-key="customfield_12345"]');
  const options = page.locator('button[data-field-key="customfield_12345"]._JX_edit_option');
  await expect(input).toBeVisible();
  await expect(input).toHaveValue('Sun is shining!');
  await expect(input).toHaveAttribute('placeholder', 'Type customtextfield');
  await expect(options).toHaveCount(0);

  await input.fill('Rain is coming');
  await input.press('Enter');
  await expect(popup.root).toContainText('CustomTextField: Rain is coming');

  await page.close();
});

test('edits multiline Environment text without treating bare Enter as save @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Environment editing coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  let currentEnvironment = 'Linux\nChrome';
  await optionsPage.context().route(jiraApiPattern(target.instanceUrl, '/rest/api/2/issue/[^/]+(?:\\?.*)?$'), async route => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const payload = JSON.parse(request.postData() || '{}');
      if (Object.prototype.hasOwnProperty.call(payload?.fields || {}, 'environment')) {
        currentEnvironment = payload.fields.environment;
      }
      await route.fulfill({status: 204, headers: {'access-control-allow-origin': '*'}, body: ''});
      return;
    }
    const response = await route.fetch();
    const payload = await response.json();
    await route.fulfill({
      status: response.status(),
      headers: {...response.headers(), 'content-type': 'application/json; charset=utf-8'},
      body: JSON.stringify({
        ...payload,
        fields: {...payload.fields, environment: currentEnvironment},
      }),
    });
  });
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^/]+/editmeta(?:\\?.*)?$', payload => ({
    ...payload,
    fields: {
      ...payload.fields,
      environment: {name: 'Environment', operations: ['set'], schema: {type: 'string'}},
    },
  }));
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);
  await expect(popup.root).toContainText('Environment: Linux Chrome');
  await popup.editButton('environment').click();
  const textarea = page.locator('textarea[data-field-key="environment"]');
  await expect(textarea).toHaveValue('Linux\nChrome');
  await textarea.press('End');
  await textarea.press('Enter');
  await expect(textarea).toHaveValue('Linux\nChrome\n');

  await textarea.fill('Linux\nFirefox');
  await page.locator('._JX_edit_save[data-field-key="environment"]').click();
  await expect(page.getByTestId('jira-toast')).toContainText('Environment updated');
  await expect(popup.root).toContainText('Environment: Linux Firefox');
  expect(currentEnvironment).toBe('Linux\nFirefox');
  await page.close();
});

test('supports editing non-custom Jira fields added through popup layout configuration @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'System field layout coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  const resolutionOptions = [
    {id: '1', name: 'Done'},
    {id: '2', name: "Won't Fix"},
  ];
  let currentResolution = null;

  await optionsPage.context().route(jiraApiPattern(target.instanceUrl, '/rest/api/2/issue/[^/]+(?:\\?.*)?$'), async route => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const payload = JSON.parse(request.postData() || '{}');
      const nextResolutionId = String(payload?.fields?.resolution?.id || '');
      currentResolution = resolutionOptions.find(option => option.id === nextResolutionId) || null;
      await route.fulfill({
        status: 204,
        headers: {'access-control-allow-origin': '*'},
        body: '',
      });
      return;
    }

    const response = await route.fetch();
    const payload = await response.json();
    await route.fulfill({
      status: response.status(),
      headers: {
        ...response.headers(),
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        ...payload,
        names: {
          ...payload.names,
          resolution: 'Resolution',
        },
        fields: {
          ...payload.fields,
          resolution: currentResolution,
        },
      }),
    });
  });

  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^/]+/editmeta(?:\\?.*)?$', (payload, request) => {
    if (request.method() !== 'GET') {
      return payload;
    }
    return {
      ...payload,
      fields: {
        ...payload.fields,
        resolution: {
          required: false,
          name: 'Resolution',
          key: 'resolution',
          schema: {
            type: 'option',
          },
          operations: ['set'],
          allowedValues: resolutionOptions,
        },
      },
    };
  });

  await configureExtension(optionsPage, buildExtensionConfig(servers, {
    customFields: [{fieldId: 'resolution', row: 2}],
  }, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);

  await expect(popup.root).toContainText('Resolution: --');
  await popup.editButton('resolution').click();
  const doneOption = popup.editOptions('resolution').filter({hasText: 'Done'}).first();
  await expect(doneOption).toBeVisible();
  await doneOption.click();

  await expect(page.getByTestId('jira-toast')).toContainText('Resolution updated');
  await expect(popup.root).toContainText('Resolution: Done');

  await page.close();
});

test('always shows the Description section and saves plain text edits through reopen in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description editor coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  let forceInitialEmptyDescription = true;
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^?]+\\?fields=[^#]+$', (payload, request) => {
    if (request.method() !== 'GET') {
      return payload;
    }
    if (!forceInitialEmptyDescription) {
      return payload;
    }
    forceInitialEmptyDescription = false;
    return {
      ...payload,
      fields: {
        ...payload.fields,
        description: null,
      },
      renderedFields: {
        ...payload.renderedFields,
        description: '',
      },
    };
  });
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^/]+/editmeta(?:\\?.*)?$', (payload, request) => {
    if (request.method() !== 'GET') {
      return payload;
    }
    return {
      ...payload,
      fields: {
        ...payload.fields,
        description: {
          name: 'Description',
          operations: ['set'],
          schema: {type: 'string'},
        },
      },
    };
  });
  await configureExtension(optionsPage, buildExtensionConfig(servers, {
    customFields: target.mode === 'mock' ? [{fieldId: 'customfield_12345', row: 2}] : [],
    tooltipLayout: {
      row1: ['issueType', 'status', 'priority'],
      row2: ['epicParent', 'sprint', 'affects', 'fixVersions'],
      row3: ['environment', 'labels'],
      contentBlocks: ['timeTracking', 'pullRequests', 'comments'],
      people: ['reporter', 'assignee'],
    },
  }, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);
  const descriptionBlock = page.locator('[data-content-block="description"]');

  await expect(descriptionBlock).toContainText('Description');
  await expect(page.getByTestId('jira-popup-description-empty')).toContainText('No description yet.');

  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await expect(input).toBeVisible();
  await input.fill('This task needs more context.');
  await page.getByTestId('jira-popup-description-save').click();

  await expect(page.getByTestId('jira-popup-description-status')).toContainText('Description updated');
  await expect(page.getByTestId('jira-popup-description-rendered')).toContainText('This task needs more context.');

  await page.locator('._JX_close_button').click();
  await expect(page.locator('._JX_title')).toHaveCount(0);
  await hoverIssueKey(page, '#popup-key');
  await expect(popup.root).toContainText('JRACLOUD-97846');
  await expect(page.getByTestId('jira-popup-description-rendered')).toContainText('This task needs more context.');

  await page.close();
});

test('keeps the Description section visible after clearing it in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description editor coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const descriptionBlock = page.locator('[data-content-block="description"]');

  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await input.fill('');
  await page.getByTestId('jira-popup-description-save').click();

  await expect(page.getByTestId('jira-popup-description-status')).toContainText('Description cleared');
  await expect(descriptionBlock).toContainText('Description');
  await expect(page.getByTestId('jira-popup-description-empty')).toContainText('No description yet.');

  await page.locator('._JX_close_button').click();
  await expect(page.locator('._JX_title')).toHaveCount(0);
  await hoverIssueKey(page, '#popup-key');
  await expect(descriptionBlock).toContainText('Description');
  await expect(page.getByTestId('jira-popup-description-empty')).toContainText('No description yet.');

  await page.close();
});

test('saves Description rich formatting through toolbar actions in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description rich-text coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const descriptionBlock = page.locator('[data-content-block="description"]');
  await page.getByTestId('jira-popup-description-edit').click();

  const input = page.getByTestId('jira-popup-description-input');
  await input.fill('This task needs what?');
  await input.evaluate(element => {
    element.focus();
    element.setSelectionRange(5, 9);
    element.dispatchEvent(new Event('select', {bubbles: true}));
  });
  await page.locator('button[data-description-format="bold"]').click();

  await input.evaluate(element => {
    const start = element.value.indexOf('what');
    element.focus();
    element.setSelectionRange(start, start + 4);
    element.dispatchEvent(new Event('select', {bubbles: true}));
  });
  await page.locator('button[data-description-format="italic"]').click();
  await page.getByTestId('jira-popup-description-save').click();

  await expect(descriptionBlock.locator('strong', {hasText: 'task'})).toHaveCount(1);
  await expect(descriptionBlock.locator('em', {hasText: 'what'})).toHaveCount(1);

  await page.locator('._JX_close_button').click();
  await expect(page.locator('._JX_title')).toHaveCount(0);
  await hoverIssueKey(page, '#popup-key');
  await expect(descriptionBlock.locator('strong', {hasText: 'task'})).toHaveCount(1);
  await expect(descriptionBlock.locator('em', {hasText: 'what'})).toHaveCount(1);

  await page.getByTestId('jira-popup-description-edit').click();
  await expect(page.getByTestId('jira-popup-description-input')).toHaveValue('This *task* needs _what_?');

  await page.close();
});

test('applies inline Description formatting line by line for multiline selections in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description multiline formatting coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const descriptionBlock = page.locator('[data-content-block="description"]');

  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await input.fill('blu\nblu2\nblu3');
  await input.evaluate(element => {
    element.focus();
    element.setSelectionRange(0, element.value.length);
    element.dispatchEvent(new Event('select', {bubbles: true}));
  });
  await page.locator('button[data-description-format="italic"]').click();
  await expect(input).toHaveValue('_blu_\n_blu2_\n_blu3_');
  await expect(input).toHaveJSProperty('selectionStart', 0);
  await expect(input).toHaveJSProperty('selectionEnd', '_blu_\n_blu2_\n_blu3_'.length);
  await page.getByTestId('jira-popup-description-save').click();

  await expect(descriptionBlock.locator('em')).toHaveText(['blu', 'blu2', 'blu3']);

  await page.getByTestId('jira-popup-description-edit').click();
  await expect(page.getByTestId('jira-popup-description-input')).toHaveValue('_blu_\n_blu2_\n_blu3_');

  await page.close();
});

test('preserves a leading newline when editing Description in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description leading-newline coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await input.fill('bla');
  await input.evaluate(element => {
    element.focus();
    element.setSelectionRange(0, 0);
  });
  await input.press('Enter');

  await expect(input).toHaveValue('\nbla');
  await expect(input).toHaveJSProperty('selectionStart', 1);
  await expect(input).toHaveJSProperty('selectionEnd', 1);

  await page.close();
});

test('preserves existing Description images when saving rich-text edits in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description rich-text image coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  let forceInitialRichDescription = true;
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^?]+\\?fields=[^#]+$', (payload, request) => {
    if (request.method() !== 'GET') {
      return payload;
    }
    const payloadWithAttachment = {
      ...payload,
      fields: {
        ...payload.fields,
        attachment: [
          ...(payload.fields?.attachment || []),
          {
            id: 'attachment-001',
            filename: 'image-20260330-204037.png',
            mimeType: 'image/png',
            content: `${target.instanceUrl}rest/api/2/attachment/content/attachment-001`,
            thumbnail: `${target.instanceUrl}rest/api/2/attachment/thumbnail/attachment-001`,
          },
        ],
      },
    };
    if (!forceInitialRichDescription) {
      return payloadWithAttachment;
    }
    forceInitialRichDescription = false;
    return {
      ...payloadWithAttachment,
      fields: {
        ...payloadWithAttachment.fields,
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [{type: 'text', text: 'This task needs what?'}],
            },
            {
              type: 'mediaSingle',
              content: [
                {
                  type: 'media',
                  attrs: {
                    alt: 'evidence.png',
                    collection: '',
                    id: 'attachment-001',
                    type: 'file',
                  },
                },
              ],
            },
          ],
        },
      },
      renderedFields: {
        ...payload.renderedFields,
        description: `<p>This task needs what?</p><p><img src="${target.instanceUrl}rest/api/2/attachment/content/attachment-001" alt="evidence.png" /></p>`,
      },
    };
  });
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const descriptionBlock = page.locator('[data-content-block="description"]');

  await expect(descriptionBlock.locator('img[alt="evidence.png"]')).toHaveCount(1);
  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await expect(input).toHaveValue('This task needs what?\n\n!evidence.png!');

  await input.evaluate(element => {
    element.focus();
    element.setSelectionRange(5, 9);
    element.dispatchEvent(new Event('select', {bubbles: true}));
  });
  await page.locator('button[data-description-format="bold"]').click();
  await page.getByTestId('jira-popup-description-save').click();

  await expect(page.getByTestId('jira-popup-description-status')).toContainText('Description updated');
  await expect(descriptionBlock.locator('strong', {hasText: 'task'})).toHaveCount(1);
  await expect(descriptionBlock.locator('img[alt="evidence.png"]')).toHaveCount(1);

  await page.locator('._JX_close_button').click();
  await expect(page.locator('._JX_title')).toHaveCount(0);
  await hoverIssueKey(page, '#popup-key');
  await expect(descriptionBlock.locator('strong', {hasText: 'task'})).toHaveCount(1);
  await expect(descriptionBlock.locator('img[alt="evidence.png"]')).toHaveCount(1);

  await page.close();
});

test('preserves wiki-style Description storage when formatting existing image markup in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description rich-text image coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  let savedDescriptionPayload = null;
  await optionsPage.context().route('**/rest/api/2/issue/**', async route => {
    const request = route.request();
    if (
      request.method() === 'PUT' &&
      request.url().includes('/rest/api/2/issue/') &&
      !request.url().includes('/comment') &&
      !request.url().includes('/worklog')
    ) {
      savedDescriptionPayload = JSON.parse(request.postData() || '{}');
    }
    await route.continue();
  });
  await patchJsonResponse(optionsPage.context(), target.instanceUrl, '/rest/api/2/issue/[^?]+\\?fields=[^#]+$', (payload, request) => {
    if (request.method() !== 'GET') {
      return payload;
    }
    return {
      ...payload,
      fields: {
        ...payload.fields,
        attachment: [
          ...(Array.isArray(payload.fields?.attachment) ? payload.fields.attachment : []),
          {
            id: 'attachment-001',
            filename: 'image-20260330-204037.png',
            mimeType: 'image/png',
            content: `${target.instanceUrl}rest/api/2/attachment/content/attachment-001`,
            thumbnail: `${target.instanceUrl}rest/api/2/attachment/thumbnail/attachment-001`,
          },
        ],
        description: 'This task needs what?\n\n!image-20260330-204037.png|width=401,alt="image-20260330-204037.png"!',
      },
      renderedFields: {
        ...payload.renderedFields,
        description: `<p>This task needs what?</p><p><img src="${target.instanceUrl}rest/api/2/attachment/content/attachment-001" alt="image-20260330-204037.png" /></p>`,
      },
    };
  });
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await expect(input).toHaveValue('This task needs what?\n\n!image-20260330-204037.png|width=401,alt="image-20260330-204037.png"!');
  await input.evaluate(element => {
    element.focus();
    element.setSelectionRange(0, 4);
    element.dispatchEvent(new Event('select', {bubbles: true}));
  });
  await page.locator('button[data-description-format="italic"]').click();
  await page.getByTestId('jira-popup-description-save').click();

  await expect(page.getByTestId('jira-popup-description-status')).toContainText('Description updated');
  await expect(page.getByTestId('jira-popup-description-status')).not.toContainText('New pasted images');
  await expect.poll(() => savedDescriptionPayload).not.toBeNull();
  expect(typeof savedDescriptionPayload.fields.description).toBe('string');
  expect(savedDescriptionPayload.fields.description).toContain('_This_ task needs what?');
  expect(savedDescriptionPayload.fields.description).toContain('!image-20260330-204037.png|width=401,alt="image-20260330-204037.png"!');

  await page.close();
});

test('shows inline error feedback when saving the Description fails in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description save failure coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await optionsPage.context().route('**/rest/api/2/issue/**', async route => {
    const request = route.request();
    const url = request.url();
    if (
      request.method() === 'PUT' &&
      url.includes('/rest/api/2/issue/') &&
      !url.includes('/comment') &&
      !url.includes('/worklog')
    ) {
      await route.fulfill({
        status: 500,
        headers: {'content-type': 'application/json; charset=utf-8'},
        body: JSON.stringify({errorMessages: ['Could not update description']}),
      });
      return;
    }
    await route.continue();
  });
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);

  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await input.fill('This description should fail to save.');
  await page.getByTestId('jira-popup-description-save').click();

  await expect(page.getByTestId('jira-popup-description-status')).toContainText('Could not update description');
  await expect(input).toHaveValue('This description should fail to save.');
  await expect(page.getByTestId('jira-popup-description-save')).toHaveText('Save');

  await page.close();
});

test('supports pasted images while editing the Description in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description image coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);

  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await pasteImageIntoTextarea(input);
  await expect(input).toHaveValue(/!pasted-image-/);
  await page.getByTestId('jira-popup-description-save').click();

  const renderedImage = page.getByTestId('jira-popup-description-rendered').locator('img._JX_previewable').last();
  await expect(renderedImage).toBeVisible();
  await renderedImage.click();
  const popup = popupModel(page);
  await expect(popup.previewOverlay).toHaveClass(/is-open/);
  await page.keyboard.press('Escape');

  await page.locator('._JX_close_button').click();
  await expect(page.locator('._JX_title')).toHaveCount(0);
  await hoverIssueKey(page, '#popup-key');
  await expect(page.getByTestId('jira-popup-description-rendered').locator('img._JX_previewable').last()).toBeVisible();

  await page.close();
});

test('supports pasted images together with rich formatting in the Description in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Description image coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);

  await page.getByTestId('jira-popup-description-edit').click();
  const input = page.getByTestId('jira-popup-description-input');
  await input.fill('This task needs context');
  await input.evaluate(element => {
    element.focus();
    element.setSelectionRange(5, 9);
    element.dispatchEvent(new Event('select', {bubbles: true}));
  });
  await page.locator('button[data-description-format="bold"]').click();
  await input.evaluate(element => {
    element.setSelectionRange(element.value.length, element.value.length);
    element.dispatchEvent(new Event('select', {bubbles: true}));
  });
  await pasteImageIntoTextarea(input);
  await expect(input).toHaveValue(/\*task\*[\s\S]*!pasted-image-/);
  await page.getByTestId('jira-popup-description-save').click();

  const renderedDescription = page.getByTestId('jira-popup-description-rendered');
  await expect(renderedDescription.locator('strong', {hasText: 'task'})).toHaveCount(1);
  await expect(renderedDescription.locator('img._JX_previewable').last()).toBeVisible();

  await page.close();
});

test('copies the Jira issue link and previews attachment images', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  if (target.mode === 'mock') {
    await servers.jira.setScenario('editable');
  } else {
    const resolvedTarget = await resolveTargetIssueKeys(target);
    await ensurePreviewAttachment(resolvedTarget.primaryIssueKey, resolvedTarget);
  }
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page, target: resolvedTarget} = await openPopup(extensionApp, servers, target);
  await page.locator('._JX_title_copy').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(`browse/${resolvedTarget.primaryIssueKey}`);

  const previewable = page.locator('._JX_previewable');
  await expect.poll(async () => previewable.count(), {timeout: 10000}).toBeGreaterThan(0);
  await previewable.first().click();
  const popup = popupModel(page);
  await expect(popup.previewOverlay).toHaveClass(/is-open/);
  await expect(popup.previewImage).toHaveAttribute('src', /\S+/);
  await page.keyboard.press('Escape');
  await page.close();
});

test('supports assign-to-me and inline edits against mocked Jira APIs', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  if (target.mode === 'mock') {
    await servers.jira.setScenario('editable');
  }
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = page.locator('._JX_container');

  if (target.mode === 'mock') {
    await popup.focus();
    await page.keyboard.press('Alt+1');
    await expect(page.getByTestId('jira-toast')).toContainText('Assigned to you');
    await expect(page.locator('._JX_title_assignee_slot [title="Assignee: Morgan Agent"]')).toHaveCount(1);

    await page.locator('._JX_field_chip_edit[data-field-key="issuetype"]').click();
    await page.locator('._JX_edit_option[data-field-key="issuetype"][data-option-id="2"]').click();
    await expect(page.getByTestId('jira-toast')).toContainText('Issue type set to Task');
    await expect(popup).toContainText('Task');

    await page.locator('._JX_field_chip_edit[data-field-key="priority"]').click();
    await page.locator('._JX_edit_option[data-field-key="priority"][data-option-id="1"]').click();
    await expect(page.getByTestId('jira-toast')).toContainText('Priority set to Highest');
    await expect(popup).toContainText('Highest');

    await page.locator('._JX_field_chip_edit[data-field-key="labels"]').click();
    const labelInput = page.locator('._JX_edit_input[data-field-key="labels"]');
    await labelInput.fill('release-candidate');
    await labelInput.press('Enter');
    await expect(page.getByTestId('jira-toast')).toContainText('Labels updated');
    await expect(popup).toContainText('release-candidate');

    await page.locator('._JX_field_chip_edit[data-field-key="status"]').click();
    await page.locator('._JX_edit_option[data-field-key="status"][data-option-id="31"]').click();
    await expect(page.getByTestId('jira-toast')).toContainText('Status moved to In Progress');
    await expect(popup).toContainText('In Progress');
  } else {
    await expect(page.locator('._JX_field_chip_edit[data-field-key="priority"]')).toHaveCount(1);
    await expect(page.locator('._JX_field_chip_edit[data-field-key="labels"]')).toHaveCount(1);
    await expect(page.locator('._JX_field_chip_edit[data-field-key="status"]')).toHaveCount(1);
  }

  await page.close();
});

test('saves the top filtered multi-select option with Enter in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Multi-select keyboard coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page);

  await page.locator('._JX_field_chip_edit[data-field-key="labels"]').click();
  const labelInput = page.locator('._JX_edit_input[data-field-key="labels"]');
  await labelInput.fill('release-candidate');
  await expect(page.locator('._JX_edit_option[data-field-key="labels"]').first()).toBeVisible();
  await labelInput.press('Enter');
  await expect(page.locator('._JX_edit_popover[data-field-key="labels"]')).toHaveCount(0);

  await expect(page.getByTestId('jira-toast')).toContainText('Labels updated');
  await expect(popup.root).toContainText('release-candidate');

  await page.close();
});

test('adds and removes watchers from the popup panel in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Watcher mutation coverage currently uses the mock Jira server only.');
  await servers.jira.setScenario('watcher-self-off');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const trigger = page.locator('._JX_watchers_trigger');
  await expect(trigger).toContainText('1');
  await expect(trigger).not.toHaveClass(/is-watching/);

  await trigger.click();
  const searchInput = page.locator('._JX_watchers_search_input');
  await expect(searchInput).toBeVisible();
  await searchInput.fill('Morgan');
  await expect(page.locator('._JX_watchers_search_result[data-watcher-id="user-me"]')).toBeVisible();
  await page.locator('._JX_watchers_search_result[data-watcher-id="user-me"]').click();

  await expect(trigger).toContainText('2');
  await expect(trigger).toHaveClass(/is-watching/);
  await expect(page.locator('._JX_watchers_feedback_row').filter({hasText: 'Morgan Agent added to watchers'})).toBeVisible();
  await expect(page.locator('._JX_watchers_row[data-watcher-id="user-me"]')).toBeVisible();
  await page.waitForTimeout(5200);
  await expect(page.locator('._JX_watchers_feedback_row').filter({hasText: 'Morgan Agent added to watchers'})).toHaveCount(0);

  await searchInput.fill('Alex');
  await expect(page.locator('._JX_watchers_search_result[data-watcher-id="user-alex"]')).toHaveCount(0);

  const myRow = page.locator('._JX_watchers_row[data-watcher-id="user-me"]');
  await myRow.hover();
  await myRow.locator('._JX_watchers_remove').click();

  await expect(trigger).toContainText('1');
  await expect(trigger).not.toHaveClass(/is-watching/);
  await expect(page.locator('._JX_watchers_feedback_row').filter({hasText: 'Morgan Agent removed from watchers'})).toBeVisible();
  await expect(page.locator('._JX_watchers_row[data-watcher-id="user-me"]')).toHaveCount(0);
  await page.waitForTimeout(5200);
  await expect(page.locator('._JX_watchers_feedback_row').filter({hasText: 'Morgan Agent removed from watchers'})).toHaveCount(0);
  await page.close();
});

test('views, searches, adds, and removes linked issues in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Linked issue mutation coverage currently uses the mock Jira server only.');
  await servers.jira.setScenario('linked-issues');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const trigger = page.getByTestId('jira-popup-linked-issues-trigger');
  // 3 children + 3 issue links + 2 external links, counted before the panel opens.
  await expect(trigger).toContainText('8');

  await trigger.click();
  const panel = page.getByTestId('jira-popup-linked-issues-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('._JX_linked_issues_category_title')).toHaveText(['Children', 'Linked issues', 'External links']);
  await expect(panel.getByTestId('jira-popup-linked-issues-view-in-jira')).toHaveAttribute('href', /\/browse\/JRACLOUD-97846#linkingmodule$/);

  const childrenSection = panel.locator('._JX_linked_issues_category[data-section="children"]');
  await expect(childrenSection.locator('._JX_linked_issues_row')).toHaveCount(3);
  await expect(childrenSection.locator('._JX_linked_issues_row[data-issue-key="JRACLOUD-97848"]')).toBeVisible();
  await expect(childrenSection.locator('._JX_linked_issues_remove')).toHaveCount(0);

  const linkedSection = panel.locator('._JX_linked_issues_category[data-section="linked"]');
  const groupHeaders = linkedSection.locator('._JX_linked_issues_section_header');
  await expect(groupHeaders.filter({hasText: 'blocks'})).toBeVisible();
  await expect(groupHeaders.filter({hasText: 'is blocked by'})).toBeVisible();
  await expect(groupHeaders.filter({hasText: 'relates to'})).toBeVisible();
  await expect(linkedSection.locator('._JX_linked_issues_row')).toHaveCount(3);
  await expect(linkedSection.locator('._JX_linked_issues_category_link')).toHaveAttribute('href', /jql=issue%20in%20linkedIssues/);

  const externalSection = panel.locator('._JX_linked_issues_category[data-section="external"]');
  const remoteRow = externalSection.locator('._JX_linked_issues_row[data-link-id="remote:9101"]');
  await expect(remoteRow.locator('._JX_linked_issues_remote_title')).toHaveText('TC-CPM-0019: Client case overview in a single window');
  await expect(remoteRow.locator('._JX_linked_issues_remote_title')).toHaveAttribute('href', 'https://qa.example.test/#/cases/key/TC-CPM-0019');
  await expect(remoteRow.locator('._JX_linked_issues_remote_source')).toHaveText('qa.example.test');
  await expect(externalSection.locator('._JX_linked_issues_section_header').filter({hasText: 'mentioned in'})).toBeVisible();

  const existingRow = panel.locator('._JX_linked_issues_row[data-issue-key="JRACLOUD-98123"]');
  await expect(existingRow.locator('._JX_linked_issues_status')).toHaveText('To Do');
  await expect(existingRow.locator('._JX_linked_issues_assignee')).toHaveAttribute('title', 'Assignee: Morgan Agent');

  const searchInput = panel.getByTestId('jira-popup-linked-issues-search');
  const results = panel.locator('._JX_linked_issues_search_result');
  await searchInput.fill('PI');
  await expect(results).toHaveCount(3);
  await searchInput.evaluate(input => input.setSelectionRange(0, 0));
  await searchInput.press('A');
  await expect(results).toHaveCount(3);
  await expect(searchInput).toHaveValue('API');
  await expect(searchInput).toHaveJSProperty('selectionStart', 1);
  await expect(searchInput).toHaveJSProperty('selectionEnd', 1);
  await expect(results.first()).toHaveAttribute('data-issue-key', 'JRACLOUD-99001');
  await expect(results.first()).not.toContainText('Same project');

  await searchInput.fill('JRACLOUD-99001, API-204');
  await expect(panel.locator('._JX_linked_issues_selected_chip')).toHaveCount(2);
  await expect(searchInput).toHaveValue('');

  await panel.getByTestId('jira-popup-linked-issues-add').click();
  await expect(trigger).toContainText('10');
  await expect(panel.locator('._JX_linked_issues_row[data-issue-key="JRACLOUD-99001"]')).toBeVisible();
  await expect(panel.locator('._JX_linked_issues_row[data-issue-key="API-204"]')).toBeVisible();

  await existingRow.hover();
  await existingRow.locator('._JX_linked_issues_remove').click();
  await expect(existingRow.locator('._JX_linked_issues_remove_confirmation')).toBeVisible();
  await existingRow.locator('._JX_linked_issues_remove_confirm').click();
  await expect(trigger).toContainText('9');
  await expect(panel.locator('._JX_linked_issues_row[data-issue-key="JRACLOUD-98123"]')).toHaveCount(0);

  await remoteRow.hover();
  await remoteRow.locator('._JX_linked_issues_remove').click();
  await expect(remoteRow.locator('._JX_linked_issues_remove_confirmation')).toContainText('TC-CPM-0019');
  // The re-render must keep the scrolled list in place so the prompt stays on screen.
  await expect(remoteRow.locator('._JX_linked_issues_remove_confirm')).toBeInViewport();
  await remoteRow.locator('._JX_linked_issues_remove_confirm').click();
  await expect(trigger).toContainText('8');
  await expect(externalSection.locator('._JX_linked_issues_row[data-link-id="remote:9101"]')).toHaveCount(0);

  await page.locator('._JX_history_toggle').click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('._JX_history_flyout')).toBeVisible();
  await page.close();
});

test('keeps failed linked issues selected when a multi-link request partially fails @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Linked issue mutation coverage currently uses the mock Jira server only.');
  await servers.jira.setScenario('linked-issues-partial-add-fails');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const trigger = page.getByTestId('jira-popup-linked-issues-trigger');
  await trigger.click();
  const panel = page.getByTestId('jira-popup-linked-issues-panel');
  await panel.getByTestId('jira-popup-linked-issues-search').fill('JRACLOUD-99001, API-204');
  await panel.getByTestId('jira-popup-linked-issues-add').click();

  await expect(trigger).toContainText('9');
  await expect(panel.locator('._JX_linked_issues_row[data-issue-key="JRACLOUD-99001"]')).toBeVisible();
  await expect(panel.locator('._JX_linked_issues_row[data-issue-key="API-204"]')).toHaveCount(0);
  await expect(panel.locator('._JX_linked_issues_selected_chip')).toHaveText('API-204');
  await expect(panel.locator('._JX_linked_issues_error')).toContainText('Could not link API-204');
  await page.close();
});

test('groups history entries and nests referenced attachments inside expanded comments in mocked mode', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'History flyout coverage currently uses the mock Jira server only.');
  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const activityStrip = page.locator('._JX_activity_strip');
  await expect(activityStrip.locator('._JX_activity_item')).toHaveCount(2);
  await expect(activityStrip.locator('._JX_watchers_trigger')).toHaveCount(1);

  const historyTrigger = page.locator('._JX_history_toggle');
  await expect(historyTrigger).toHaveAttribute('title', 'View change history');

  await historyTrigger.click();

  const flyout = page.locator('._JX_history_flyout');
  await expect(flyout).toBeVisible();
  await expect(historyTrigger.locator('strong')).toHaveCount(0);

  await expect(flyout.locator('._JX_history_entry')).toHaveCount(3);
  const plainCommentEvent = flyout.locator('._JX_history_rich_event_comment').filter({hasText: 'Initial comment with a link'});
  await expect(plainCommentEvent).toHaveCount(1);
  const attachmentCommentEvent = flyout.locator('._JX_history_rich_event_comment').filter({hasText: 'Testirano na internom testnom okruzenju'});
  await expect(attachmentCommentEvent).toHaveCount(1);
  await expect(attachmentCommentEvent.locator('._JX_history_rich_preview')).toContainText('Testirano na internom testnom okruzenju');
  await expect(attachmentCommentEvent).toContainText('2 attachments');
  await expect(flyout).not.toContainText('Worklog ID');
  await expect(flyout).toContainText('Time estimate:');
  await expect(flyout).not.toContainText('timeestimate:');

  await expect(flyout.locator('._JX_history_change').filter({hasText: 'image-2026-03-17-10-47-20-728.png'})).toHaveCount(0);
  await expect(flyout.locator('._JX_history_change').filter({hasText: 'image-2026-03-17-10-48-30-600.png'})).toHaveCount(0);
  await expect(flyout.locator('._JX_history_change').filter({hasText: 'standalone-graph.png'})).toHaveCount(1);

  await attachmentCommentEvent.locator('summary').click();
  await expect(attachmentCommentEvent.locator('._JX_history_attachment_item')).toHaveCount(2);
  await expect(attachmentCommentEvent.locator('._JX_history_rich_section_body')).toContainText('Prikaz bi trebao biti izjednacen');
  await expect(flyout).toContainText('10m');

  const descriptionEvent = flyout.locator('._JX_history_rich_event_description').first();
  await descriptionEvent.locator('summary').click();
  const descriptionBody = descriptionEvent.locator('._JX_history_rich_section_body');
  await expect(descriptionBody).toContainText('Updated rollout checklist for JRACLOUD-97000');
  await expect(descriptionBody.locator('strong', {hasText: 'A DESCRIPTION'})).toHaveCount(1);
  await expect(descriptionBody.locator('u', {hasText: 'and a rich one!'})).toHaveCount(1);
  await expect(descriptionBody.locator('em', {hasText: 'and a rich one!'})).toHaveCount(1);
  await expect(descriptionBody).toContainText('With images:');
  await expect(descriptionBody.locator('img._JX_previewable[alt="standalone-graph.png"]')).toHaveCount(1);
  await expect(flyout.locator('a._JX_history_issue_link', {hasText: 'JRACLOUD-97000'}).first()).toHaveAttribute('href', /browse\/JRACLOUD-97000$/);

  await page.keyboard.press('Escape');
  await expect(page.locator('._JX_history_flyout')).toHaveCount(0);
  await expect(page.locator('._JX_title')).toHaveCount(1);

  await page.keyboard.press('Escape');
  await expect(page.locator('._JX_title')).toHaveCount(0);

  await page.close();
});

test('reopens history after closing it while changelog is still loading in mocked mode', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'History flyout loading coverage currently uses the mock Jira server only.');
  await servers.jira.setScenario('editable-slow-changelog');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const historyTrigger = page.locator('._JX_history_toggle');

  await historyTrigger.click();
  await expect(page.locator('._JX_history_loading')).toBeVisible();

  await page.locator('body').click({position: {x: 10, y: 10}});
  await expect(page.locator('._JX_history_flyout')).toHaveCount(0);

  await page.waitForTimeout(350);

  await historyTrigger.click();
  await expect(page.locator('._JX_history_entry')).toHaveCount(3);
  await expect(page.locator('._JX_history_loading')).toHaveCount(0);

  await page.close();
});

test('supports mentions and saving new comments in mocked mode', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  if (target.mode === 'mock') {
    await servers.jira.setScenario('editable');
  }
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page, target: resolvedTarget} = await openPopup(extensionApp, servers, target);
  const commentInput = page.locator('._JX_comment_input');
  const mentionQuery = target.mode === 'mock' ? 'mor' : 'ge';
  if (target.mode === 'live') {
    const mentionUsers = await getMentionUsers(mentionQuery, target);
    test.skip(!mentionUsers.length, 'No mention suggestions are available for the live Jira tenant.');
  }
  await commentInput.fill(`@${mentionQuery}`);
  await expect(page.locator('._JX_comment_mention_option').first()).toBeVisible();
  if (target.mode === 'mock') {
    await expectMentionMenuNearTextareaCaret(commentInput, page.locator('._JX_comment_compose ._JX_comment_mentions'));
    await page.locator('._JX_comment_compose ._JX_comment_mention_option', {hasText: 'Morgan Agent'}).click();
  } else {
    await commentInput.press('ArrowDown');
    await commentInput.press('Enter');
  }
  if (target.mode === 'mock') {
    await expect(commentInput).toHaveValue('@Morgan Agent ');
    await expect(commentInput).not.toHaveValue(/\[~/);
  }
  const commentText = ` Investigated and reproduced locally. [playwright-${Date.now()}]`;
  await commentInput.type(commentText);

  const existingCommentIds = target.mode === 'live'
    ? new Set((await getIssueComments(resolvedTarget.primaryIssueKey, resolvedTarget)).map(comment => String(comment.id)))
    : null;

  await page.locator('._JX_comment_save').click({modifiers: target.mode === 'mock' ? ['Control'] : []});

  const newestComment = page.locator('._JX_comment').last();
  await expect(newestComment).toContainText('Investigated and reproduced locally.');
  if (target.mode === 'mock') {
    await expect(newestComment.locator('._JX_mention')).toContainText('Morgan Agent');
    const [existingCommentFontSize, newestCommentFontSize] = await Promise.all([
      page.locator('._JX_comment').first().locator('._JX_comment_body').evaluate(node => window.getComputedStyle(node).fontSize),
      newestComment.locator('._JX_comment_body').evaluate(node => window.getComputedStyle(node).fontSize),
    ]);
    expect(newestCommentFontSize).toBe(existingCommentFontSize);
    await page.locator('._JX_history_toggle').click();
    await expect(page.locator('._JX_history_rich_preview').first()).toContainText('@Morgan Agent');
  }

  if (target.mode === 'live') {
    const nextComments = await getIssueComments(resolvedTarget.primaryIssueKey, resolvedTarget);
    const createdComment = nextComments.find(comment => !existingCommentIds.has(String(comment.id)) && String(comment.body || '').includes('[playwright-'));
    if (createdComment?.id) {
      await deleteIssueComment(resolvedTarget.primaryIssueKey, createdComment.id, resolvedTarget);
    }
  }
  await page.close();
});

test('silently pins the popup when starting a new comment so pointer exit does not dismiss it @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Comment draft pinning is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page).root;
  const commentInput = page.locator('._JX_comment_input');

  await commentInput.click();
  await commentInput.fill('Draft comment that should stay open');

  await expect(page.locator('._JX_container')).toHaveClass(/container-pinned/);
  await expect(page.locator('body')).not.toContainText('Pinned. Press Esc to close.');

  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);

  await expect(popup).toBeVisible();
  await expect(commentInput).toHaveValue('Draft comment that should stay open');
  await page.close();
});

test('adds and removes a comment reaction through authoritative refresh in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Reaction mutation coverage is deterministic in mocked mode only.');
  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const firstComment = page.locator('._JX_comment').first();
  await firstComment.locator('._JX_comment_reaction_more').click();
  await firstComment.locator('._JX_comment_reaction_button[data-emoji-id="1f44d"]').click();

  const pill = firstComment.locator('._JX_comment_reaction_pill[data-emoji-id="1f44d"]');
  await expect(pill).toBeVisible();
  await expect(pill.locator('._JX_comment_reaction_count')).toHaveText('1');
  await expect(pill).toHaveClass(/is-reacted/);

  await pill.click();
  await expect(firstComment.locator('._JX_comment_reaction_pill[data-emoji-id="1f44d"]')).toHaveCount(0);
  await page.close();
});

test('supports user tagging while editing comments in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Edit mention coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const commentInput = page.locator('._JX_comment_input');
  await commentInput.fill('editable mention test');
  await page.locator('._JX_comment_save').click();

  const newestComment = page.locator('._JX_comment').last();
  await newestComment.locator('._JX_comment_edit_button').click();
  const editInput = newestComment.locator('._JX_comment_edit_input');
  await editInput.fill(`${await editInput.inputValue()} @ale`);
  await expect(page.locator('._JX_comment_edit_mention_option').first()).toBeVisible();
  await expectMentionMenuNearTextareaCaret(editInput, newestComment.locator('._JX_comment_edit_mentions'));
  await page.locator('._JX_comment_edit_mention_option', {hasText: 'Alex Reviewer'}).click();
  await expect(editInput).toHaveValue(/@Alex Reviewer/);
  await expect(editInput).not.toHaveValue(/\[~/);
  await newestComment.locator('._JX_comment_edit_save').click({modifiers: ['Control']});

  await expect(page.locator('._JX_comment').last()).toContainText('Alex Reviewer');
  await expect(page.locator('._JX_comment').last().locator('._JX_mention')).toContainText('Alex Reviewer');

  await page.close();
});

test('deletes an owned comment through confirmation in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Comment deletion coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const uniqueText = `Delete lifecycle ${Date.now()}`;
  await page.locator('._JX_comment_input').fill(uniqueText);
  await page.locator('._JX_comment_save').click();

  const ownedComment = page.locator('._JX_comment', {hasText: uniqueText});
  await expect(ownedComment).toBeVisible();
  const commentId = await ownedComment.getAttribute('data-comment-id');
  const comment = page.locator(`._JX_comment[data-comment-id="${commentId}"]`);
  await ownedComment.locator('._JX_comment_delete_button').click();
  await expect(comment.locator('._JX_comment_delete_confirm')).toBeVisible();
  await comment.locator('._JX_comment_delete_confirm').click();
  await expect(comment).toHaveCount(0);

  await page.close();
});

test('silently pins the popup when editing a comment so pointer exit does not dismiss it @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Comment edit pinning is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const popup = popupModel(page).root;
  const composer = page.locator('._JX_comment_input');
  await composer.fill('Owned comment that will enter edit mode');
  await page.locator('._JX_comment_save').click();

  const comment = page.locator('._JX_comment').last();
  await expect(comment.locator('._JX_comment_edit_button')).toBeVisible();

  await comment.locator('._JX_comment_edit_button').click();

  const editInput = comment.locator('._JX_comment_edit_input');
  await editInput.fill('Edited comment draft that should stay open');

  await expect(page.locator('._JX_container')).toHaveClass(/container-pinned/);
  await expect(page.locator('body')).not.toContainText('Pinned. Press Esc to close.');

  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);

  await expect(popup).toBeVisible();
  await expect(editInput).toHaveValue('Edited comment draft that should stay open');
  await page.close();
});

test('preserves literal text when editing comments that already contain mentions in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Mention edit coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const commentInput = page.locator('._JX_comment_input');
  await commentInput.fill('@mor');
  await expect(page.locator('._JX_comment_mention_option').first()).toBeVisible();
  await commentInput.press('ArrowDown');
  await commentInput.press('Enter');
  await commentInput.type(' mentioned once.');
  await page.locator('._JX_comment_save').click();

  const newestComment = page.locator('._JX_comment').last();
  await expect(newestComment.locator('._JX_mention')).toHaveCount(1);

  await newestComment.locator('._JX_comment_edit_button').click();
  const editInput = newestComment.locator('._JX_comment_edit_input');
  const originalDraft = await editInput.inputValue();
  await expect(editInput).toHaveValue(/@Morgan Agent/);
  await editInput.fill(`Literal @Morgan Agent\n${originalDraft}`);
  await newestComment.locator('._JX_comment_edit_save').click();

  const savedComment = page.locator('._JX_comment').last();
  await expect(savedComment.locator('._JX_mention')).toHaveCount(1);
  await expect(savedComment.locator('._JX_comment_body')).toContainText('Literal @Morgan Agent');
  await expect(savedComment.locator('._JX_comment_body')).toContainText('mentioned once.');

  await page.close();
});

test('preserves rendered formatting for comments with attachment markup in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Rendered comment formatting coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const formattedComment = page.locator('._JX_comment').filter({hasText: 'Prikaz bi trebao biti izjednacen'}).first();

  await expect(formattedComment.locator('strong')).toContainText('nije dobar');

  await page.close();
});

test('uploads a pasted image into the comment composer in mocked mode @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Pasted-image upload coverage is deterministic in mocked mode only.');

  await servers.jira.setScenario('editable');
  await configureExtension(optionsPage, baseConfig(servers, target));

  const {page} = await openPopup(extensionApp, servers, target);
  const persistedCommentText = `Persisted attachment preview ${Date.now()}`;
  await pasteImageIntoTextarea(page.locator('._JX_comment_input'));
  await page.locator('._JX_comment_input').type(`\n\n${persistedCommentText}`);

  await expect(page.locator('._JX_comment_upload_status')).toContainText('Attached to issue');
  await expect(page.locator('._JX_comment_input')).toHaveValue(/!pasted-image.*\.png!/);

  const uploadedFileName = await page.locator('._JX_comment_upload_name').textContent();
  const attachmentThumb = page.locator('._JX_thumb').filter({hasText: uploadedFileName || ''}).locator('img._JX_previewable');
  await expect(attachmentThumb).toHaveCount(1);
  await expect(attachmentThumb).toHaveAttribute('src', /^data:image\//);

  await page.locator('._JX_comment_save').click();
  const savedComment = page.locator('._JX_comment').last();
  const savedCommentImage = savedComment.locator('img._JX_previewable');
  await expect(savedComment).toContainText(persistedCommentText);
  await expect(savedCommentImage).toHaveCount(1);
  await expect(savedCommentImage).toHaveAttribute('src', /^data:image\//);

  await savedCommentImage.click();
  await expect(page.locator('._JX_preview_overlay')).toHaveClass(/is-open/);
  await expect(page.locator('._JX_preview_image')).toHaveAttribute('src', /^data:image\//);
  await page.locator('._JX_preview_overlay').click({position: {x: 8, y: 8}});
  await expect(page.locator('._JX_preview_overlay')).not.toHaveClass(/is-open/);

  await page.locator('._JX_history_toggle').click();
  const commentImageAfterHistoryOpen = page.locator(`._JX_comment img._JX_previewable[alt="${uploadedFileName || ''}"]`);
  await expect(commentImageAfterHistoryOpen).toHaveCount(1);
  const uploadedHistoryAttachment = page.locator('button._JX_history_attachment_preview', {hasText: uploadedFileName || ''}).first();
  await expect(uploadedHistoryAttachment).toHaveCount(1);
  await page.locator('._JX_history_flyout details').filter({hasText: persistedCommentText}).first().locator('summary').click();
  const historyAttachmentInlinePreview = page.locator(`._JX_history_attachment_item img._JX_previewable[alt="${uploadedFileName || ''}"]`).first();
  await expect(historyAttachmentInlinePreview).toHaveCount(1);
  await expect(historyAttachmentInlinePreview).toHaveAttribute('src', /^data:image\//);
  await uploadedHistoryAttachment.click();
  await expect(page.locator('._JX_preview_overlay')).toHaveClass(/is-open/);
  await expect(page.locator('._JX_preview_image')).toHaveAttribute('src', /^data:image\//);
  await page.locator('._JX_preview_overlay').click({position: {x: 8, y: 8}});

  await page.locator('._JX_close_button').click();
  await expect(page.locator('._JX_title')).toHaveCount(0);
  await hoverIssueKey(page, '#popup-key');
  await expect(page.locator('._JX_container')).toContainText('JRACLOUD-97846');

  const samePageReopenedComment = page.locator('._JX_comment').filter({hasText: persistedCommentText}).last();
  const samePageReopenedCommentImage = samePageReopenedComment.locator(`img._JX_previewable[alt="${uploadedFileName || ''}"]`);
  await expect(samePageReopenedCommentImage).toHaveCount(1);
  await expect(samePageReopenedCommentImage).toHaveAttribute('src', /^data:image\//);
  await page.locator('._JX_history_toggle').click();
  const samePageReopenedHistoryEvent = page.locator('._JX_history_rich_event_comment').filter({hasText: persistedCommentText}).first();
  await expect(samePageReopenedHistoryEvent).toHaveCount(1);
  await samePageReopenedHistoryEvent.locator('summary').click();
  const samePageReopenedHistoryImage = samePageReopenedHistoryEvent.locator(`img._JX_previewable[alt="${uploadedFileName || ''}"]`);
  await expect(samePageReopenedHistoryImage).toHaveCount(1);
  await expect(samePageReopenedHistoryImage).toHaveAttribute('src', /^data:image\//);

  await page.goto(`${servers.allowedPage.origin}/popup-actions`);
  await injectContentScript(extensionApp, page);
  await expect.poll(async () => page.locator('._JX_container').count()).toBe(1);
  await hoverIssueKey(page, '#popup-key');
  await expect(page.locator('._JX_container')).toContainText('JRACLOUD-97846');

  const reopenedComment = page.locator('._JX_comment').filter({hasText: persistedCommentText}).last();
  const reopenedCommentImage = reopenedComment.locator(`img._JX_previewable[alt="${uploadedFileName || ''}"]`);
  await expect(reopenedCommentImage).toHaveCount(1);
  await expect(reopenedCommentImage).toHaveAttribute('src', /^data:image\//);
  await reopenedCommentImage.click();
  await expect(page.locator('._JX_preview_overlay')).toHaveClass(/is-open/);
  await expect(page.locator('._JX_preview_image')).toHaveAttribute('src', /^data:image\//);
  await page.locator('._JX_preview_overlay').click({position: {x: 8, y: 8}});

  await page.locator('._JX_history_toggle').click();
  const reopenedHistoryEvent = page.locator('._JX_history_rich_event_comment').filter({hasText: persistedCommentText}).first();
  await expect(reopenedHistoryEvent).toHaveCount(1);
  await reopenedHistoryEvent.locator('summary').click();
  const reopenedHistoryInlinePreview = reopenedHistoryEvent.locator(`img._JX_previewable[alt="${uploadedFileName || ''}"]`);
  await expect(reopenedHistoryInlinePreview).toHaveCount(1);
  await expect(reopenedHistoryInlinePreview).toHaveAttribute('src', /^data:image\//);
  const reopenedHistoryAttachment = reopenedHistoryEvent.locator('button._JX_history_attachment_preview', {hasText: uploadedFileName || ''}).first();
  await expect(reopenedHistoryAttachment).toHaveCount(1);
  await reopenedHistoryAttachment.click();
  await expect(page.locator('._JX_preview_overlay')).toHaveClass(/is-open/);
  await expect(page.locator('._JX_preview_image')).toHaveAttribute('src', /^data:image\//);

  await page.close();
});

test('a Jira Server thumbnail image in a comment previews the full attachment, not its thumbnail @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: false});
  test.skip(target.mode !== 'mock', 'The thumbnail markup comes from the mock.');
  await servers.jira.setScenario('thumbnail-comment-image');
  await configureExtension(optionsPage, baseConfig(servers, target));
  const {page} = await openPopup(extensionApp, servers, target);

  // The rendered comment links the attachment around an <img> of its thumbnail, with no alt.
  const thumbnail = page.locator('._JX_comments a[file-preview-id="903"] img._JX_previewable');
  await expect(thumbnail).toBeVisible();
  await thumbnail.click();
  const popup = popupModel(page);
  await expect(popup.previewOverlay).toHaveClass(/is-open/);
  // standalone-graph.png is 2560px wide; the thumbnail placeholder is 100px.
  await expect.poll(() => popup.previewImage.evaluate(image => image.naturalWidth)).toBe(2560);
  await page.close();
});

test('links each value of a multi-value chip to its own filter @mock-only', async ({extensionApp, optionsPage, servers}) => {
  const target = requireJiraTestTarget(test, servers, {requireAuth: process.env.MOCK === 'false'});
  test.skip(target.mode !== 'mock', 'Uses a mock scenario with two values per field.');
  await servers.jira.setScenario('multiple-values');
  await configureExtension(optionsPage, baseConfig(servers, target, {
    customFields: [{fieldId: 'customfield_12345', row: 2}, {fieldId: 'customfield_55555', row: 3}],
  }));

  const {page} = await openPopup(extensionApp, servers, target);
  const fixChip = page.locator('._JX_field_chip').filter({hasText: 'Fix version'});
  const fixLinks = fixChip.locator('a._JX_field_chip_inline_link');
  await expect(fixLinks).toHaveText(['Fix version:', '2026.04', '2026.04.1']);
  await expect(fixLinks.nth(0)).toHaveAttribute('href', /fixVersion%20in%20\(%222026\.04%22%2C%20%222026\.04\.1%22\)/);
  await expect(fixLinks.nth(1)).toHaveAttribute('href', /fixVersion%20%3D%20%222026\.04%22$/);
  await expect(fixLinks.nth(2)).toHaveAttribute('href', /fixVersion%20%3D%20%222026\.04\.1%22$/);
  await expect(fixLinks.nth(2)).toHaveAttribute('title', /2026\.04\.1/);

  const affectsChip = page.locator('._JX_field_chip').filter({hasText: 'Affects'});
  const affectsLinks = affectsChip.locator('a._JX_field_chip_inline_link');
  await expect(affectsLinks).toHaveText(['Affects:', '2026.03', '2026.05']);
  await expect(affectsLinks.nth(2)).toHaveAttribute('href', /affectedVersion%20%3D%20%222026\.05%22$/);
  await expect(page.locator('._JX_field_chip_edit[data-field-key="fixVersions"]')).toHaveCount(1);

  // The sprint icon links to every listed sprint; each name links to its own.
  const sprintLinks = page.getByTestId('jira-popup-field-sprint').locator('a._JX_field_chip_inline_link');
  await expect(sprintLinks).toHaveText(['Sprint', 'Sprint 42 (active)', 'Sprint 44 (active)']);
  await expect(sprintLinks.nth(0)).toHaveAttribute('href', /sprint%20%3D%2042%20OR%20sprint%20%3D%2044/);
  await expect(sprintLinks.nth(2)).toHaveAttribute('href', /sprint%20%3D%2044$/);

  const platformLinks = page.locator('._JX_field_chip').filter({hasText: 'Platforms'}).locator('a._JX_field_chip_inline_link');
  await expect(platformLinks).toHaveText(['Platforms:', 'Web', 'Mobile']);
  await expect(platformLinks.nth(0)).toHaveAttribute('href', /Platforms%20in%20\(%22Web%22%2C%20%22Mobile%22\)/);
  await expect(platformLinks.nth(2)).toHaveAttribute('href', /Platforms%20%3D%20%22Mobile%22$/);
  if (betaScreenshotDir) {
    await page.locator('._JX_container').screenshot({path: path.join(betaScreenshotDir, 'popup-multi-value-chips.png')});
  }
  await page.close();
});
