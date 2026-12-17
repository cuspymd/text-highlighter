import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { test, expect, sendHighlightMessage, expectHighlightSpan } from './fixtures';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Helper to open the extension's pages-list.html
async function openPagesList(page, extensionId) {
  const url = `chrome-extension://${extensionId}/pages-list.html`;
  await page.goto(url);
}

async function acceptModalAndGetMessage(page) {
  const modal = page.locator('.custom-modal');
  await expect(modal).toBeVisible();
  const message = ((await page.locator('.modal-content p').textContent()) || '').trim();
  await page.locator('.modal-confirm').click();
  return message;
}

async function clickMoreMenuItem(page, selector) {
  await page.locator('#more-menu-btn').click();
  const menuItem = page.locator(selector);
  await expect(menuItem).toBeVisible();
  await menuItem.click();
}

test.describe('Pages List UI and Delete All Pages', () => {
  test('search jumps to the original highlight in an existing tab and a newly restored tab', async ({ context, background, extensionId }) => {
    const original = await context.newPage();
    await original.goto(`file:///${path.join(__dirname, 'navigation-page.html')}`);
    await original.bringToFront();
    await original.locator('#destination').click({ clickCount: 3 });
    await sendHighlightMessage(background, 'yellow');
    const highlighted = original.locator('#destination .text-highlighter-extension').first();
    await expect(highlighted).toBeVisible();
    await original.evaluate(() => window.scrollTo(0, 0));
    const originalUrl = original.url();

    const list = await context.newPage();
    await openPagesList(list, extensionId);
    await list.locator('#search-input').fill('distinctive');
    const sentence = list.locator('.page-highlights .highlight-main[role="button"]');
    await expect(sentence).toHaveCount(1);
    const tabCount = context.pages().length;
    await sentence.click();
    await expect.poll(() => original.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    expect(context.pages()).toHaveLength(tabCount);
    await expect(highlighted).toBeInViewport();
    await expect(sentence).not.toHaveAttribute('aria-busy', 'true');

    await original.close();
    await list.bringToFront();
    const opened = context.waitForEvent('page');
    await sentence.focus();
    await sentence.press('Enter');
    const restored = await opened;
    await restored.waitForURL(originalUrl);
    await expect.poll(() => restored.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    await expect(restored.locator('#destination .text-highlighter-extension').first()).toBeInViewport();
    await expect(sentence).not.toHaveAttribute('aria-busy', 'true');
  });

  test('should show highlighted pages and delete all', async ({ context, background, extensionId }) => {
    // 1. test-page.html: highlight first p
    const page1 = await context.newPage();
    await page1.goto(`file:///${path.join(__dirname, 'test-page.html')}`);
    const firstParagraph1 = page1.locator('p').first();
    const textToSelect1 = await firstParagraph1.textContent();
    await firstParagraph1.click({ clickCount: 3 });
    const selected1 = await page1.evaluate(() => window.getSelection().toString().trim());
    expect(selected1).toBe(textToSelect1.trim());
    await sendHighlightMessage(background, 'yellow');

    // 2. test-page2.html: highlight first p
    const page2 = await context.newPage();
    await page2.goto(`file:///${path.join(__dirname, 'test-page2.html')}`);
    const firstParagraph2 = page2.locator('p').first();
    await firstParagraph2.click({ clickCount: 3 });

    await sendHighlightMessage(background, 'yellow');

    // 3. Open pages-list.html
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    // 4. Verify both pages are listed
    await expect(listPage.locator('.page-item')).toHaveCount(2);

    // 5. Click deleteAllPages button and confirm in custom modal
    const deleteAllBtn = listPage.locator('.btn-delete-all');
    await expect(deleteAllBtn).toBeVisible();
    await deleteAllBtn.click();
    const confirmBtn = listPage.locator('.modal-confirm');
    await expect(confirmBtn).toBeVisible();
    await confirmBtn.click();

    // 6. Verify no pages are listed
    await expect(listPage.locator('.page-item')).toHaveCount(0);
    await expect(listPage.locator('#no-pages')).toBeVisible();
    await listPage.close();
  });

  test('should show custom confirm modal when deleting a single page and delete only after confirm', async ({ context, background, extensionId }) => {
    const page1 = await context.newPage();
    await page1.goto(`file:///${path.join(__dirname, 'test-page.html')}`);
    const firstParagraph1 = page1.locator('p').first();
    await firstParagraph1.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'yellow');

    const page2 = await context.newPage();
    await page2.goto(`file:///${path.join(__dirname, 'test-page2.html')}`);
    const firstParagraph2 = page2.locator('p').first();
    await firstParagraph2.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'yellow');

    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const pageItems = listPage.locator('.page-item');
    await expect(pageItems).toHaveCount(2);

    const firstDeleteBtn = pageItems.first().locator('.btn-delete');
    await firstDeleteBtn.click();

    const modal = listPage.locator('.custom-modal');
    await expect(modal).toBeVisible();
    const cancelBtn = listPage.locator('.modal-cancel');
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();
    await expect(modal).toHaveCount(0);
    await expect(pageItems).toHaveCount(2);

    await firstDeleteBtn.click();
    const confirmBtn = listPage.locator('.modal-confirm');
    await expect(confirmBtn).toBeVisible();
    await confirmBtn.click();

    await expect(pageItems).toHaveCount(1);
    await listPage.close();
  });

  test('Verify export highlights behavior after highlighting h1 on test-page.html and h2 on test-page3.html', async ({ context, background, extensionId }) => {
    // 1. test-page.html: h1 highlight (yellow)
    const page1 = await context.newPage();
    await page1.goto(`file:///${path.join(__dirname, 'test-page.html')}`);
    const h1 = page1.locator('h1');
    const h1Text = await h1.textContent();
    await h1.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'yellow');
    const h1Span = h1.locator('span.text-highlighter-extension');
    await expectHighlightSpan(h1Span, { color: 'rgb(255, 255, 0)', text: h1Text });

    // 2. test-page3.html: h2 highlight (green)
    const page3 = await context.newPage();
    await page3.goto(`file:///${path.join(__dirname, 'test-page3.html')}`);
    const h2 = page3.locator('h2').first();
    const h2Text = await h2.textContent();
    await h2.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'green');
    const h2Span = h2.locator('span.text-highlighter-extension');
    await expectHighlightSpan(h2Span, { color: 'rgb(0, 128, 0)', text: h2Text });

    // 3. Click export button in pages-list.html
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);
    const [download] = await Promise.all([
      listPage.waitForEvent('download'),
      clickMoreMenuItem(listPage, '#export-all-btn'),
    ]);
    const downloadPath = await download.path();
    const exported = JSON.parse(fs.readFileSync(downloadPath, 'utf-8'));

    // 4. Verify that the exported data includes highlights from both pages
    const exportedPages = exported.pages;
    expect(exportedPages.length).toBeGreaterThanOrEqual(2);
    const pageHtmlNames = exportedPages.map(p => p.url || p.title || '');
    const hasTestPage = pageHtmlNames.some(name => name.includes('test-page.html'));
    const hasTestPage3 = pageHtmlNames.some(name => name.includes('test-page3.html'));
    expect(hasTestPage).toBeTruthy();
    expect(hasTestPage3).toBeTruthy();
    const allHighlights = exportedPages.flatMap(page => page.highlights);
    const texts = allHighlights.map(h => h.text.trim());
    const colors = allHighlights.map(h => h.color);
    expect(texts).toContain(h1Text.trim());
    expect(texts).toContain(h2Text.trim());
    expect(colors).toContain('yellow');
    expect(colors).toContain('green');
  });

  test('exports every page as one Markdown file named for the day', async ({ context, background, extensionId }) => {
    const page1 = await context.newPage();
    await page1.goto(`file:///${path.join(__dirname, 'test-page.html')}`);
    const h1 = page1.locator('h1');
    const h1Text = (await h1.textContent()).trim();
    await h1.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'yellow');
    await expect(h1.locator('span.text-highlighter-extension')).toBeVisible();

    const page3 = await context.newPage();
    await page3.goto(`file:///${path.join(__dirname, 'test-page3.html')}`);
    const h2 = page3.locator('h2').first();
    const h2Text = (await h2.textContent()).trim();
    await h2.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'green');
    await expect(h2.locator('span.text-highlighter-extension')).toBeVisible();

    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);
    await expect(listPage.locator('.page-item')).toHaveCount(2);
    const [download] = await Promise.all([
      listPage.waitForEvent('download'),
      clickMoreMenuItem(listPage, '#export-markdown-btn'),
    ]);

    expect(download.suggestedFilename()).toMatch(/^marks-highlights-\d{4}-\d{2}-\d{2}\.md$/);
    const markdown = fs.readFileSync(await download.path(), 'utf-8');
    expect(markdown).toMatch(/^# .+\n\n.+\n\n## \[/);
    expect(markdown).toMatch(/^> .*Welcome to the Test Page/m);
    expect(markdown).toContain(h1Text);
    expect(markdown).toContain(h2Text);
    // Newest first, as the list shows them: test-page3 was highlighted last.
    expect(markdown.indexOf('test-page3.html')).toBeLessThan(markdown.indexOf('test-page.html'));
    await listPage.close();
  });

  test('Verify that highlights from test-page.html and test-page3.html are both included in the export', async ({ context, background, extensionId }) => {
    // 1. test-page.html: h1 highlight (yellow)
    const page1 = await context.newPage();
    await page1.goto(`file:///${path.join(__dirname, 'test-page.html')}`);
    const h1 = page1.locator('h1');
    const h1Text = await h1.textContent();
    await h1.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'yellow');
    const h1Span = h1.locator('span.text-highlighter-extension');
    await expectHighlightSpan(h1Span, { color: 'rgb(255, 255, 0)', text: h1Text });

    // 2. test-page3.html: h2 highlight (green)
    const page3 = await context.newPage();
    await page3.goto(`file:///${path.join(__dirname, 'test-page3.html')}`);
    const h2 = page3.locator('h2').first();
    const h2Text = await h2.textContent();
    await h2.click({ clickCount: 3 });
    await sendHighlightMessage(background, 'green');
    const h2Span = h2.locator('span.text-highlighter-extension');
    await expectHighlightSpan(h2Span, { color: 'rgb(0, 128, 0)', text: h2Text });

    // 3. Click export button in pages-list.html
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);
    const [download] = await Promise.all([
      listPage.waitForEvent('download'),
      clickMoreMenuItem(listPage, '#export-all-btn'),
    ]);
    const downloadPath = await download.path();
    const exported = JSON.parse(fs.readFileSync(downloadPath, 'utf-8'));

    // 4. Verify that the exported data includes highlights from both pages
    const exportedPages = exported.pages;
    expect(exportedPages.length).toBeGreaterThanOrEqual(2);
    const pageHtmlNames = exportedPages.map(p => p.url || p.title || '');
    const hasTestPage = pageHtmlNames.some(name => name.includes('test-page.html'));
    const hasTestPage3 = pageHtmlNames.some(name => name.includes('test-page3.html'));
    expect(hasTestPage).toBeTruthy();
    expect(hasTestPage3).toBeTruthy();
    const allHighlights = exportedPages.flatMap(page => page.highlights);
    const texts = allHighlights.map(h => h.text.trim());
    const colors = allHighlights.map(h => h.color);
    expect(texts).toContain(h1Text.trim());
    expect(texts).toContain(h2Text.trim());
    expect(colors).toContain('yellow');
    expect(colors).toContain('green');
  });

  test('Verify that pages are displayed in the list after importing all-highlights-test.json', async ({ context, extensionId }) => {
    // 1. Open pages-list.html (Storage is initialized in a new context)
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    // 2. Select file after clicking import button
    const jsonPath = path.join(__dirname, 'all-highlights-test.json');

    // Set file after opening file input by clicking importBtn
    await clickMoreMenuItem(listPage, '#import-btn');
    await listPage.setInputFiles('#import-file', jsonPath);
    await acceptModalAndGetMessage(listPage);

    // 3. Verify that there are 2 or more page items after import is complete
    const pageItems = listPage.locator('.page-item');
    await expect(pageItems).toHaveCount(2);

    // 4. Check if each page URL text is included
    const urls = await pageItems.locator('.page-url').allTextContents();
    expect(urls.some(u => u.includes('test-page.html'))).toBeTruthy();
    expect(urls.some(u => u.includes('test-page2.html'))).toBeTruthy();

    await listPage.close();
  });

  test('search expands filtered page details, highlights matching text, and refresh clears the search input', async ({ context, extensionId }) => {
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const jsonPath = path.join(__dirname, 'all-highlights-test.json');
    await clickMoreMenuItem(listPage, '#import-btn');
    await listPage.setInputFiles('#import-file', jsonPath);
    await acceptModalAndGetMessage(listPage);

    const searchInput = listPage.locator('#search-input');
    await searchInput.fill('sample');

    const pageItems = listPage.locator('.page-item');
    await expect(pageItems).toHaveCount(1);

    const expandedHighlights = pageItems.first().locator('.page-highlights');
    await expect(expandedHighlights).toBeVisible();

    const matchedMark = expandedHighlights.locator('.highlight-text mark.search-match');
    await expect(matchedMark).toContainText('sample');

    const refreshBtn = listPage.locator('#refresh-btn');
    await refreshBtn.click();

    await expect(searchInput).toHaveValue('');
    await expect(pageItems).toHaveCount(2);
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(0);

    await listPage.close();
  });

  test('copies a page and uses the same icon for search-result copying', async ({ context, extensionId }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const jsonPath = path.join(__dirname, 'all-highlights-test.json');
    await clickMoreMenuItem(listPage, '#import-btn');
    await listPage.setInputFiles('#import-file', jsonPath);
    await acceptModalAndGetMessage(listPage);

    const firstPage = listPage.locator('.page-item').first();
    await firstPage.locator('.btn-details').click();
    const highlight = firstPage.locator('.highlight-item').first();
    const pageCopyButton = firstPage.locator('.page-title-row > .copy-page-btn');
    await expect(pageCopyButton).toBeVisible();
    await expect(pageCopyButton).toHaveText('');
    await expect(firstPage.locator('.page-actions .copy-page-btn')).toHaveCount(0);
    await expect(listPage.locator('.copy-highlight-btn')).toHaveCount(0);

    const sentence = ((await highlight.locator('.highlight-text').textContent()) || '').trim();
    const sourceUrl = ((await firstPage.locator('.page-url').textContent()) || '').trim();
    await pageCopyButton.click();
    const clipboard = await listPage.evaluate(() => navigator.clipboard.readText());

    expect(clipboard).toContain('## [');
    expect(clipboard).toContain(`> ${sentence}`);
    expect(clipboard).toContain(sourceUrl);
    await expect(listPage.locator('#copy-status')).not.toBeEmpty();

    await listPage.locator('#search-input').fill(sentence);
    const searchCopyButton = listPage.locator('#copy-search-results-btn');
    await expect(searchCopyButton).toBeVisible();
    await expect(searchCopyButton).toHaveText('');
    expect(await searchCopyButton.innerHTML()).toBe(await pageCopyButton.innerHTML());
    await listPage.close();
  });

  test('expand/collapse all button toggles visible page highlights and tracks partial state', async ({ context, extensionId }) => {
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const jsonPath = path.join(__dirname, 'all-highlights-test.json');
    await clickMoreMenuItem(listPage, '#import-btn');
    await listPage.setInputFiles('#import-file', jsonPath);
    await acceptModalAndGetMessage(listPage);

    const pageItems = listPage.locator('.page-item');
    await expect(pageItems).toHaveCount(2);
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(0);

    const expandAllBtn = listPage.locator('#expand-all-btn');
    await expect(expandAllBtn).toBeVisible();
    await expect(expandAllBtn).toHaveAttribute('aria-pressed', 'false');
    await expandAllBtn.click();

    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(2);
    await expect(expandAllBtn).toHaveAttribute('aria-pressed', 'true');

    await expandAllBtn.click();
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(0);
    await expect(expandAllBtn).toHaveAttribute('aria-pressed', 'false');

    await pageItems.nth(0).locator('.btn-details').click();
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(1);
    await expect(expandAllBtn).toHaveAttribute('aria-pressed', 'false');

    await pageItems.nth(1).locator('.btn-details').click();
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(2);
    await expect(expandAllBtn).toHaveAttribute('aria-pressed', 'true');

    await pageItems.nth(0).locator('.btn-details').click();
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(1);
    await expect(expandAllBtn).toHaveAttribute('aria-pressed', 'false');

    await expandAllBtn.click();
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(2);
    await expect(expandAllBtn).toHaveAttribute('aria-pressed', 'true');

    await listPage.locator('#refresh-btn').click();
    await expect(listPage.locator('.page-highlights:visible')).toHaveCount(0);

    await listPage.close();
  });

  test('more actions menu opens and closes from the toolbar', async ({ context, extensionId }) => {
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const moreMenu = listPage.locator('#more-menu');
    await expect(moreMenu).toBeHidden();

    await listPage.locator('#more-menu-btn').click();
    await expect(moreMenu).toBeVisible();
    await expect(listPage.locator('#export-all-btn')).toBeVisible();
    await expect(listPage.locator('#export-markdown-btn')).toBeVisible();
    await expect(listPage.locator('#import-btn')).toBeVisible();

    await listPage.keyboard.press('Escape');
    await expect(moreMenu).toBeHidden();

    await listPage.close();
  });

  test('Verify that only safe URLs are imported when importing JSON containing unsafe URLs', async ({ context, extensionId }) => {
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const jsonPath = path.join(__dirname, 'import-mixed-unsafe-urls.json');
    await clickMoreMenuItem(listPage, '#import-btn');
    await listPage.setInputFiles('#import-file', jsonPath);
    const modalMessages = [
      await acceptModalAndGetMessage(listPage),
      await acceptModalAndGetMessage(listPage),
    ];

    // Only 1 safe URL (test-page.html) should be imported
    const pageItems = listPage.locator('.page-item');
    await expect(pageItems).toHaveCount(1);

    const urls = await pageItems.locator('.page-url').allTextContents();
    expect(urls.some(u => u.includes('test-page.html'))).toBeTruthy();

    // Check if unsafe URL skip alert was displayed
    expect(modalMessages.some(m => m.includes('2'))).toBeTruthy();

    await listPage.close();
  });

  test('Verify that import is blocked when all URLs in JSON are unsafe', async ({ context, extensionId }) => {
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const jsonPath = path.join(__dirname, 'import-all-unsafe-urls.json');
    await clickMoreMenuItem(listPage, '#import-btn');
    await listPage.setInputFiles('#import-file', jsonPath);
    const modalMessages = [
      await acceptModalAndGetMessage(listPage),
      await acceptModalAndGetMessage(listPage),
    ];

    // No pages should be imported
    await expect(listPage.locator('.page-item')).toHaveCount(0);
    await expect(listPage.locator('#no-pages')).toBeVisible();

    // Check if 2 unsafe URL related alerts were displayed (skipped + all unsafe)
    expect(modalMessages.length).toBe(2);

    await listPage.close();
  });

  test('Verify that import partially succeeds when JSON includes schema-invalid pages', async ({ context, extensionId }) => {
    const listPage = await context.newPage();
    await openPagesList(listPage, extensionId);

    const jsonPath = path.join(__dirname, 'import-mixed-schema-invalid.json');
    await clickMoreMenuItem(listPage, '#import-btn');
    await listPage.setInputFiles('#import-file', jsonPath);
    const modalMessages = [
      await acceptModalAndGetMessage(listPage),
      await acceptModalAndGetMessage(listPage),
    ];

    // Only valid page should be imported
    const pageItems = listPage.locator('.page-item');
    await expect(pageItems).toHaveCount(1);

    const urls = await pageItems.locator('.page-url').allTextContents();
    expect(urls.some(u => u.includes('test-page.html'))).toBeTruthy();
    expect(urls.some(u => u.includes('test-page2.html'))).toBeFalsy();

    // Schema warning + success alerts
    expect(modalMessages.length).toBe(2);

    await listPage.close();
  });
});
