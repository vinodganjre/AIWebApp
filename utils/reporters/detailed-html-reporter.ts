import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
  TestStep,
} from '@playwright/test/reporter';

interface DetailedHtmlReporterOptions {
  outputFile?: string;
  title?: string;
}

type ReportStatus = 'passed' | 'failed' | 'skipped' | 'flaky';

interface ReportStep {
  title: string;
  category: string;
  duration: number;
  params?: Record<string, unknown>;
  error?: TestError;
  steps: ReportStep[];
}

interface ReportAttachment {
  name: string;
  contentType: string;
  href?: string;
  bodyText?: string;
  bodySize?: number;
}

interface ReportAttempt {
  retry: number;
  status: TestResult['status'];
  duration: number;
  startTime: Date;
  workerIndex: number;
  parallelIndex: number;
  errors: TestError[];
  steps: ReportStep[];
  stdout: string;
  stderr: string;
  attachments: ReportAttachment[];
  annotations: TestResult['annotations'];
}

interface ReportTestEntry {
  id: string;
  title: string;
  suitePath: string[];
  project: string;
  file: string;
  line: number;
  column: number;
  status: ReportStatus;
  outcome: ReturnType<TestCase['outcome']>;
  expectedStatus: string;
  duration: number;
  timeout: number;
  attempts: ReportAttempt[];
  annotations: TestCase['annotations'];
  tags: string[];
}

interface ReportMeta {
  title: string;
  status: FullResult['status'];
  startTime: Date;
  endedAt: Date;
  generatedAt: Date;
  duration: number;
  playwrightVersion: string;
  workers: number;
  projects: string;
  testFiles: string[];
  configFile: string;
  rootDir: string;
  testDir: string;
  commandLine: string;
  platform: string;
  nodeVersion: string;
  globalErrors: TestError[];
}

const dateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  timeZoneName: 'short',
});

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

function cleanText(value: string): string {
  return value.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

function formatDateTime(value: Date | string | undefined): string {
  if (!value) {
    return '—';
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  return dateTimeFormatter.format(date);
}

function formatDuration(milliseconds: number | undefined): string {
  if (milliseconds === undefined || !Number.isFinite(milliseconds) || milliseconds < 0) {
    return '—';
  }

  if (milliseconds < 1000) {
    return `${Math.round(milliseconds)} ms`;
  }

  if (milliseconds < 60_000) {
    return `${(milliseconds / 1000).toFixed(2)} s`;
  }

  const minutes = Math.floor(milliseconds / 60_000);
  const seconds = (milliseconds % 60_000) / 1000;
  return `${minutes}m ${seconds.toFixed(1)}s`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatParams(params: Record<string, unknown>): string {
  try {
    const text = JSON.stringify(params, null, 2);
    return truncate(text, 800);
  } catch {
    return truncate(String(params), 800);
  }
}

function serializeStep(step: TestStep): ReportStep {
  return {
    title: step.title,
    category: step.category,
    duration: step.duration,
    params: step.params && Object.keys(step.params).length > 0 ? step.params : undefined,
    error: step.error,
    steps: step.steps.map(serializeStep),
  };
}

function serializeTextChunks(chunks: Array<string | Buffer>): string {
  return chunks
    .map((chunk) => (typeof chunk === 'string' ? chunk : chunk.toString('utf8')))
    .join('');
}

function getReportHref(filePath: string, reportDirectory: string): string {
  const relativePath = path.relative(reportDirectory, filePath);

  if (path.isAbsolute(relativePath)) {
    return pathToFileURL(filePath).href;
  }

  return relativePath
    .split(path.sep)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function serializeAttachment(
  attachment: TestResult['attachments'][number],
  reportDirectory: string,
): ReportAttachment {
  const result: ReportAttachment = {
    name: attachment.name,
    contentType: attachment.contentType,
  };

  if (attachment.path) {
    result.href = getReportHref(attachment.path, reportDirectory);
  }

  if (attachment.body) {
    result.bodySize = attachment.body.length;
    if (
      attachment.contentType.startsWith('text/') ||
      attachment.contentType.includes('json') ||
      attachment.contentType.includes('xml')
    ) {
      result.bodyText = truncate(cleanText(attachment.body.toString('utf8')), 4000);
    }
  }

  return result;
}

function classifyTest(test: TestCase): ReportStatus {
  const outcome = test.outcome();

  if (outcome === 'flaky') {
    return 'flaky';
  }

  if (outcome === 'skipped') {
    return 'skipped';
  }

  if (outcome === 'unexpected') {
    return 'failed';
  }

  return 'passed';
}

function getProjectName(test: TestCase): string {
  const project = test.parent.project();
  return project?.name ?? 'default';
}

function getSuitePath(test: TestCase): string[] {
  const titles: string[] = [];
  let suite: Suite | undefined = test.parent;

  while (suite) {
    if (suite.type === 'describe') {
      titles.unshift(suite.title);
    }
    suite = suite.parent;
  }

  return titles;
}

function getProjectRoot(config: FullConfig): string {
  return config.configFile ? path.dirname(config.configFile) : process.cwd();
}

function relativeToProjectRoot(config: FullConfig, filePath: string): string {
  const relative = path.relative(getProjectRoot(config), filePath);
  return relative.split(path.sep).join('/');
}

function buildTestEntry(
  test: TestCase,
  config: FullConfig,
  reportDirectory: string,
): ReportTestEntry {
  const attempts: ReportAttempt[] = test.results.map((result) => ({
    retry: result.retry,
    status: result.status,
    duration: result.duration,
    startTime: result.startTime,
    workerIndex: result.workerIndex,
    parallelIndex: result.parallelIndex,
    errors: result.errors.length > 0 ? result.errors : result.error ? [result.error] : [],
    steps: result.steps.map(serializeStep),
    stdout: serializeTextChunks(result.stdout),
    stderr: serializeTextChunks(result.stderr),
    attachments: result.attachments.map((attachment) =>
      serializeAttachment(attachment, reportDirectory),
    ),
    annotations: result.annotations,
  }));

  const finalAttempt = attempts.at(-1);

  return {
    id: test.id,
    title: test.title,
    suitePath: getSuitePath(test),
    project: getProjectName(test),
    file: relativeToProjectRoot(config, test.location.file),
    line: test.location.line,
    column: test.location.column,
    status: classifyTest(test),
    outcome: test.outcome(),
    expectedStatus: test.expectedStatus,
    duration: finalAttempt?.duration ?? 0,
    timeout: test.timeout,
    attempts,
    annotations: test.annotations,
    tags: test.tags,
  };
}

function statusLabel(status: ReportStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function attemptStatusClass(status: TestResult['status']): string {
  if (status === 'passed') {
    return 'passed';
  }

  if (status === 'skipped') {
    return 'skipped';
  }

  return 'failed';
}

function runStatusLabel(status: FullResult['status']): string {
  switch (status) {
    case 'passed':
      return 'Passed';
    case 'failed':
      return 'Failed';
    case 'timedout':
      return 'Timed out';
    case 'interrupted':
      return 'Interrupted';
  }
}

function runStatusClass(status: FullResult['status']): string {
  if (status === 'passed') {
    return 'passed';
  }

  if (status === 'failed' || status === 'timedout') {
    return 'failed';
  }

  return 'skipped';
}

function renderError(error: TestError, depth = 0): string {
  const location = error.location
    ? `${error.location.file}:${error.location.line}:${error.location.column}`
    : '';

  const stack = error.stack ? cleanText(error.stack) : '';
  const snippet = error.snippet ? cleanText(error.snippet) : '';
  const message = error.message ? cleanText(error.message) : '';
  const value = error.value !== undefined ? cleanText(String(error.value)) : '';

  return `<div class="error-card">
    ${message ? `<div class="error-message">${escapeHtml(message)}</div>` : ''}
    ${value && value !== message ? `<pre class="light error-value">${escapeHtml(value)}</pre>` : ''}
    ${location ? `<div class="error-meta">Location: ${escapeHtml(location)}</div>` : ''}
    ${stack ? `<details class="error-details" open><summary>Stack trace</summary><pre>${escapeHtml(stack)}</pre></details>` : ''}
    ${snippet ? `<details class="error-details"><summary>Source snippet</summary><pre>${escapeHtml(snippet)}</pre></details>` : ''}
    ${
      error.cause && depth < 3
        ? `<div class="error-cause"><strong>Cause</strong>${renderError(error.cause, depth + 1)}</div>`
        : ''
    }
  </div>`;
}

function renderErrors(errors: TestError[]): string {
  if (errors.length === 0) {
    return '';
  }

  return `<div class="detail-section">
    <h4>Errors (${errors.length})</h4>
    ${errors.map((error) => renderError(error)).join('')}
  </div>`;
}

function renderStep(step: ReportStep): string {
  const params = step.params ? formatParams(step.params) : '';
  const childSteps = step.steps.map(renderStep).join('');
  const errorMessage = step.error
    ? cleanText(step.error.message ?? step.error.value ?? 'Step failed')
    : '';

  return `<li class="step">
    <div class="step-row">
      <span class="step-title">${escapeHtml(cleanText(step.title))}</span>
      <span class="step-cat">${escapeHtml(step.category)}</span>
      <span class="step-duration">${formatDuration(step.duration)}</span>
    </div>
    ${params ? `<pre class="step-params">${escapeHtml(params)}</pre>` : ''}
    ${errorMessage ? `<div class="step-error">${escapeHtml(errorMessage)}</div>` : ''}
    ${childSteps ? `<ul class="steps nested">${childSteps}</ul>` : ''}
  </li>`;
}

function renderSteps(steps: ReportStep[]): string {
  if (steps.length === 0) {
    return '<p class="muted">No steps recorded for this attempt.</p>';
  }

  return `<ul class="steps">${steps.map(renderStep).join('')}</ul>`;
}

function renderAnnotations(annotations: Array<{ type: string; description?: string }>): string {
  return `<div class="tag-list">${annotations
    .map((annotation) => {
      const text = annotation.description
        ? `${annotation.type}: ${annotation.description}`
        : annotation.type;
      return `<span class="tag">${escapeHtml(text)}</span>`;
    })
    .join('')}</div>`;
}

function renderAttachments(attachments: ReportAttachment[]): string {
  if (attachments.length === 0) {
    return '';
  }

  const items = attachments
    .map((attachment) => {
      const name = escapeHtml(attachment.name);
      const contentType = escapeHtml(attachment.contentType);
      let media = '';
      let link = '';

      if (attachment.href) {
        const href = escapeHtml(attachment.href);
        if (attachment.contentType.startsWith('image/')) {
          media = `<a href="${href}" target="_blank" rel="noopener noreferrer"><img src="${href}" alt="${name}" loading="lazy"></a>`;
        } else if (attachment.contentType.startsWith('video/')) {
          media = `<video controls preload="metadata" src="${href}"></video>`;
        }

        link = `<div class="attachment-link"><a href="${href}" target="_blank" rel="noopener noreferrer">Open attachment</a> <span class="muted">(${contentType})</span></div>`;
      } else {
        link = `<div class="attachment-link muted">${contentType}${
          attachment.bodySize !== undefined ? ` · ${formatBytes(attachment.bodySize)} inline` : ''
        }</div>`;
      }

      const preview = attachment.bodyText
        ? `<details class="attachment-preview"><summary>Preview content</summary><pre class="light">${escapeHtml(attachment.bodyText)}</pre></details>`
        : '';

      return `<div class="attachment">
        <div class="attachment-title">${name}</div>
        ${media}
        ${link}
        ${preview}
      </div>`;
    })
    .join('');

  return `<div class="detail-section">
    <h4>Attachments (${attachments.length})</h4>
    <div class="attachment-grid">${items}</div>
  </div>`;
}

function renderAttempt(attempt: ReportAttempt): string {
  const annotations =
    attempt.annotations.length > 0
      ? `<div class="detail-section"><h4>Annotations</h4>${renderAnnotations(attempt.annotations)}</div>`
      : '';
  const stdout = attempt.stdout.trim()
    ? `<div class="detail-section"><h4>Standard output</h4><pre class="light">${escapeHtml(cleanText(attempt.stdout))}</pre></div>`
    : '';
  const stderr = attempt.stderr.trim()
    ? `<div class="detail-section"><h4>Standard error</h4><pre class="light">${escapeHtml(cleanText(attempt.stderr))}</pre></div>`
    : '';

  return `<section class="attempt">
    <div class="attempt-header">
      <strong>Attempt ${attempt.retry + 1}</strong>
      <span class="badge ${attemptStatusClass(attempt.status)}">${escapeHtml(attempt.status)}</span>
      <span class="meta-chip">Duration: ${formatDuration(attempt.duration)}</span>
      <span class="meta-chip">Worker ${attempt.workerIndex} · parallel ${attempt.parallelIndex}</span>
      <span class="meta-chip">Started: ${formatDateTime(attempt.startTime)}</span>
    </div>
    ${renderErrors(attempt.errors)}
    ${renderAttachments(attempt.attachments)}
    <div class="detail-section">
      <h4>Steps</h4>
      ${renderSteps(attempt.steps)}
    </div>
    ${stdout}
    ${stderr}
    ${annotations}
  </section>`;
}

function renderTestCard(entry: ReportTestEntry): string {
  const firstError = entry.attempts.flatMap((attempt) => attempt.errors)[0];
  const firstErrorMessage = firstError?.message ? cleanText(firstError.message) : '';
  const failurePreview =
    entry.status === 'failed' && firstErrorMessage
      ? `<span class="failure-preview">${escapeHtml(truncate(firstErrorMessage, 220))}</span>`
      : '';
  const suitePath = entry.suitePath.length > 0 ? entry.suitePath.join(' › ') : '—';
  const attempts = entry.attempts.map(renderAttempt).join('');
  const attemptsLabel =
    entry.attempts.length === 0
      ? 'Not run'
      : entry.attempts.length === 1
        ? '1 attempt'
        : `${entry.attempts.length} attempts`;

  const searchableText = [
    entry.title,
    ...entry.suitePath,
    entry.project,
    entry.file,
    entry.status,
    entry.outcome,
    entry.expectedStatus,
    ...entry.tags,
    ...entry.annotations.map((annotation) => `${annotation.type} ${annotation.description ?? ''}`),
  ]
    .join(' ')
    .toLowerCase();

  const tags =
    entry.tags.length > 0
      ? `<div class="detail-section"><h4>Tags</h4><div class="tag-list">${entry.tags
          .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
          .join('')}</div></div>`
      : '';

  const annotations =
    entry.annotations.length > 0
      ? `<div class="detail-section"><h4>Test annotations</h4>${renderAnnotations(entry.annotations)}</div>`
      : '';

  return `<details class="test-card" data-status="${escapeHtml(entry.status)}" data-search="${escapeHtml(searchableText)}">
    <summary>
      <span class="chevron" aria-hidden="true">▶</span>
      <span class="badge ${entry.status}">${statusLabel(entry.status)}</span>
      <span class="test-main">
        <span class="test-title">${escapeHtml(entry.title)}</span>
        <span class="test-path">${escapeHtml(suitePath)} · ${escapeHtml(entry.file)}:${entry.line}</span>
        ${failurePreview}
      </span>
      <span class="test-stats">
        <span class="pill">${escapeHtml(entry.project)}</span>
        <span class="stat">${formatDuration(entry.duration)}</span>
        <span class="stat">${attemptsLabel}</span>
      </span>
    </summary>
    <div class="test-body">
      <dl class="detail-grid">
        <div><dt>Status</dt><dd>${escapeHtml(entry.status)}</dd></div>
        <div><dt>Outcome</dt><dd>${escapeHtml(entry.outcome)}</dd></div>
        <div><dt>Expected status</dt><dd>${escapeHtml(entry.expectedStatus)}</dd></div>
        <div><dt>Project</dt><dd>${escapeHtml(entry.project)}</dd></div>
        <div><dt>Duration</dt><dd>${formatDuration(entry.duration)}</dd></div>
        <div><dt>Attempts</dt><dd>${entry.attempts.length}</dd></div>
        <div><dt>File</dt><dd>${escapeHtml(entry.file)}</dd></div>
        <div><dt>Line</dt><dd>${entry.line}</dd></div>
        <div><dt>Column</dt><dd>${entry.column}</dd></div>
        <div><dt>Timeout</dt><dd>${formatDuration(entry.timeout)}</dd></div>
        <div><dt>Test ID</dt><dd><code>${escapeHtml(entry.id)}</code></dd></div>
        <div><dt>Suite path</dt><dd>${escapeHtml(suitePath)}</dd></div>
      </dl>
      ${tags}
      ${annotations}
      <div class="detail-section attempts-section">
        <h3>Execution attempts</h3>
        ${attempts || '<p class="muted">This test has no execution results.</p>'}
      </div>
    </div>
  </details>`;
}

function renderHtml(meta: ReportMeta, tests: ReportTestEntry[]): string {
  const counts = {
    total: tests.length,
    passed: tests.filter((test) => test.status === 'passed').length,
    failed: tests.filter((test) => test.status === 'failed').length,
    skipped: tests.filter((test) => test.status === 'skipped').length,
    flaky: tests.filter((test) => test.status === 'flaky').length,
  };

  const filters: Array<{ key: 'all' | ReportStatus; label: string; count: number }> = [
    { key: 'all', label: 'All', count: counts.total },
    { key: 'passed', label: 'Passed', count: counts.passed },
    { key: 'failed', label: 'Failed', count: counts.failed },
    { key: 'skipped', label: 'Skipped', count: counts.skipped },
    { key: 'flaky', label: 'Flaky', count: counts.flaky },
  ];

  const testFilesHtml =
    meta.testFiles.length > 0
      ? meta.testFiles.map((file) => `<code>${escapeHtml(file)}</code>`).join(' ')
      : '<span class="muted">None</span>';

  const globalErrorsHtml =
    meta.globalErrors.length > 0
      ? `<div class="detail-section global-errors">
          <h2>Runner errors (${meta.globalErrors.length})</h2>
          ${meta.globalErrors.map((error) => renderError(error)).join('')}
        </div>`
      : '';

  const testCards = tests.map(renderTestCard).join('\n');
  const reportClass = runStatusClass(meta.status);
  const workersUsed = new Set(
    tests.flatMap((test) =>
      test.attempts.map((attempt) => attempt.workerIndex).filter((index) => index >= 0),
    ),
  ).size;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(meta.title)}</title>
  <style>
    :root {
      --bg: #f3f6fa;
      --surface: #ffffff;
      --surface-muted: #f8fafc;
      --border: #dde5ef;
      --text: #172033;
      --muted: #64748b;
      --accent: #2563eb;
      --passed: #15803d;
      --passed-bg: #dcfce7;
      --failed: #b91c1c;
      --failed-bg: #fee2e2;
      --skipped: #475569;
      --skipped-bg: #e2e8f0;
      --flaky: #a16207;
      --flaky-bg: #fef3c7;
      --radius: 16px;
      --shadow: 0 6px 24px rgba(15, 23, 42, 0.07);
    }

    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    html { scroll-behavior: smooth; }

    body {
      margin: 0;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: var(--text);
      background: linear-gradient(180deg, #eaf1ff 0, #f6f8fc 360px, #f3f6fa 100%);
      line-height: 1.5;
    }

    a { color: var(--accent); }
    code {
      font-family: "Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
      font-size: 0.92em;
      background: #eef2f7;
      border-radius: 5px;
      padding: 1px 5px;
      overflow-wrap: anywhere;
    }

    .container {
      width: min(1440px, calc(100% - 40px));
      margin: 0 auto;
      padding: 28px 0 64px;
    }

    .hero {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 24px;
      align-items: flex-start;
      padding: 30px 34px;
      border-radius: 22px;
      color: #fff;
      background: linear-gradient(135deg, #0f172a 0%, #1e3a8a 55%, #2563eb 100%);
      box-shadow: 0 18px 44px rgba(30, 64, 175, 0.25);
    }

    .hero h1 {
      margin: 0;
      font-size: clamp(24px, 3vw, 36px);
      letter-spacing: -0.02em;
    }

    .hero-subtitle {
      margin: 8px 0 0;
      color: #dbeafe;
      font-size: 14px;
    }

    .hero-side {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 10px;
    }

    .hero-meta {
      color: #dbeafe;
      font-size: 13px;
      text-align: left;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      width: fit-content;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      white-space: nowrap;
    }

    .badge.passed { color: var(--passed); background: var(--passed-bg); }
    .badge.failed { color: var(--failed); background: var(--failed-bg); }
    .badge.skipped { color: var(--skipped); background: var(--skipped-bg); }
    .badge.flaky { color: var(--flaky); background: var(--flaky-bg); }

    .hero .badge {
      padding: 7px 14px;
      font-size: 12px;
      background: rgba(255, 255, 255, 0.16);
      color: #fff;
      border: 1px solid rgba(255, 255, 255, 0.28);
    }

    .hero .badge.passed { border-color: #86efac; color: #dcfce7; }
    .hero .badge.failed { border-color: #fca5a5; color: #fee2e2; }
    .hero .badge.skipped { border-color: #cbd5e1; color: #f1f5f9; }

    .summary-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
      gap: 16px;
      margin: 24px 0;
    }

    .summary-card {
      padding: 18px 20px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-top: 4px solid #94a3b8;
      border-radius: var(--radius);
      box-shadow: var(--shadow);
    }

    .summary-card .label {
      display: block;
      margin-bottom: 6px;
      color: var(--muted);
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.09em;
      text-transform: uppercase;
    }

    .summary-card .value {
      display: block;
      font-size: 32px;
      font-weight: 800;
      line-height: 1.1;
      font-variant-numeric: tabular-nums;
    }

    .summary-card .hint {
      display: block;
      margin-top: 4px;
      color: var(--muted);
      font-size: 12px;
    }

    .summary-card.tone-passed { border-top-color: #16a34a; }
    .summary-card.tone-passed .value { color: var(--passed); }
    .summary-card.tone-failed { border-top-color: #dc2626; }
    .summary-card.tone-failed .value { color: var(--failed); }
    .summary-card.tone-skipped { border-top-color: #64748b; }
    .summary-card.tone-skipped .value { color: var(--skipped); }
    .summary-card.tone-flaky { border-top-color: #d97706; }
    .summary-card.tone-flaky .value { color: var(--flaky); }
    .summary-card.tone-accent { border-top-color: #2563eb; }
    .summary-card.tone-accent .value { color: var(--accent); font-size: 24px; padding-top: 7px; }

    .panel {
      margin-top: 20px;
      padding: 24px 26px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
    }

    .panel h2 {
      margin: 0 0 18px;
      font-size: 20px;
      letter-spacing: -0.01em;
    }

    .panel h3 {
      margin: 0 0 12px;
      font-size: 16px;
    }

    .meta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 18px 24px;
      margin: 0;
    }

    .meta-item dt {
      margin-bottom: 4px;
      color: var(--muted);
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .meta-item dd {
      margin: 0;
      font-size: 14px;
      overflow-wrap: anywhere;
    }

    .meta-item dd code { margin: 0 4px 4px 0; display: inline-block; }

    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      margin-bottom: 18px;
    }

    .filters { display: flex; flex-wrap: wrap; gap: 8px; }

    .filter-btn,
    .action-btn {
      border: 1px solid var(--border);
      border-radius: 999px;
      background: #fff;
      color: var(--text);
      padding: 8px 13px;
      font: inherit;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
    }

    .filter-btn:hover,
    .action-btn:hover { border-color: #93c5fd; background: #eff6ff; }
    .filter-btn:active, .action-btn:active { transform: translateY(1px); }

    .filter-btn.active {
      border-color: var(--accent);
      background: var(--accent);
      color: #fff;
    }

    .search-input {
      flex: 1 1 240px;
      max-width: 420px;
      min-width: 180px;
      padding: 9px 12px;
      border: 1px solid var(--border);
      border-radius: 10px;
      font: inherit;
      font-size: 14px;
      color: var(--text);
      background: #fff;
      outline: none;
    }

    .search-input:focus { border-color: #60a5fa; box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12); }

    .controls-spacer { flex: 1 1 auto; }
    .controls-actions { display: flex; flex-wrap: wrap; gap: 8px; }

    .visible-summary {
      margin: 0 0 12px;
      color: var(--muted);
      font-size: 13px;
    }

    .test-card {
      margin-bottom: 14px;
      overflow: hidden;
      background: var(--surface);
      border: 1px solid var(--border);
      border-left: 5px solid #94a3b8;
      border-radius: 14px;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.05);
    }

    .test-card[data-status="passed"] { border-left-color: #16a34a; }
    .test-card[data-status="failed"] { border-left-color: #dc2626; }
    .test-card[data-status="skipped"] { border-left-color: #64748b; }
    .test-card[data-status="flaky"] { border-left-color: #d97706; }

    .test-card > summary {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      padding: 16px 20px;
      cursor: pointer;
      list-style: none;
    }

    .test-card > summary::-webkit-details-marker { display: none; }
    .test-card > summary:hover { background: #f8fbff; }
    .test-card[open] > summary { background: #f8fbff; border-bottom: 1px solid var(--border); }

    .chevron {
      color: #64748b;
      font-size: 12px;
      transition: transform 0.18s ease;
    }

    .test-card[open] .chevron { transform: rotate(90deg); }

    .test-main {
      flex: 1 1 320px;
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .test-title {
      font-size: 15px;
      font-weight: 750;
      color: var(--text);
    }

    .test-path {
      margin-top: 2px;
      color: var(--muted);
      font-size: 12.5px;
      overflow-wrap: anywhere;
    }

    .failure-preview {
      margin-top: 6px;
      color: var(--failed);
      font-size: 12.5px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }

    .test-stats {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      color: var(--muted);
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
    }

    .pill {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 999px;
      background: #eff6ff;
      color: #1d4ed8;
      font-size: 12px;
      font-weight: 700;
    }

    .stat { white-space: nowrap; }

    .test-body {
      padding: 20px 22px 24px;
      background: #fbfcfe;
    }

    .detail-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 14px 22px;
      margin: 0;
    }

    .detail-grid > div { min-width: 0; }

    .detail-grid dt {
      margin-bottom: 2px;
      color: var(--muted);
      font-size: 10.5px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .detail-grid dd {
      margin: 0;
      font-size: 13px;
      overflow-wrap: anywhere;
    }

    .detail-section { margin-top: 18px; }
    .detail-section h3 { margin: 0 0 12px; font-size: 15px; }
    .detail-section h4 {
      margin: 0 0 8px;
      color: #334155;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }

    .tag-list { display: flex; flex-wrap: wrap; gap: 7px; }

    .tag {
      display: inline-block;
      max-width: 100%;
      padding: 4px 9px;
      border-radius: 7px;
      background: #eef2f7;
      color: #334155;
      font-size: 12px;
      overflow-wrap: anywhere;
    }

    .attempt {
      margin-top: 12px;
      padding: 14px 16px 16px;
      background: #fff;
      border: 1px solid var(--border);
      border-radius: 12px;
    }

    .attempt-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }

    .meta-chip {
      display: inline-block;
      padding: 3px 8px;
      border-radius: 6px;
      background: #f1f5f9;
      color: #475569;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }

    .steps {
      margin: 6px 0 0;
      padding: 0;
      list-style: none;
    }

    .steps.nested {
      margin: 4px 0 0 16px;
      padding-left: 14px;
      border-left: 1px dashed #cbd5e1;
    }

    .step { padding: 2px 0; }

    .step-row {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 8px;
      padding: 3px 0;
      font-size: 13px;
    }

    .step-title { font-weight: 650; color: #1e293b; }

    .step-cat {
      padding: 1px 6px;
      border-radius: 5px;
      background: #f1f5f9;
      color: #64748b;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.03em;
    }

    .step-duration {
      margin-left: auto;
      color: var(--muted);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }

    .step-params {
      margin: 2px 0 6px;
      padding: 6px 8px;
      background: #f8fafc;
      color: #475569;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      font-size: 11.5px;
      max-height: 180px;
    }

    .step-error {
      margin: 3px 0 6px;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--failed-bg);
      color: var(--failed);
      font-size: 12px;
      white-space: pre-wrap;
    }

    pre {
      margin: 8px 0 0;
      padding: 12px 14px;
      max-height: 360px;
      overflow: auto;
      border-radius: 10px;
      background: #0f172a;
      color: #e2e8f0;
      font-family: "Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
      font-size: 12.5px;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
      tab-size: 2;
    }

    pre.light {
      background: #f8fafc;
      color: #334155;
      border: 1px solid #e2e8f0;
    }

    .error-card {
      margin: 8px 0;
      padding: 12px 14px;
      border: 1px solid #fecaca;
      border-radius: 10px;
      background: #fff7f7;
    }

    .error-message {
      color: #991b1b;
      font-weight: 750;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .error-meta {
      margin-top: 4px;
      color: #7f1d1d;
      font-size: 12px;
      overflow-wrap: anywhere;
    }

    .error-details { margin-top: 8px; }
    .error-details summary { cursor: pointer; color: #7f1d1d; font-size: 12px; font-weight: 700; }
    .error-cause { margin-top: 10px; padding-left: 12px; border-left: 3px solid #fca5a5; }
    .error-value { margin-top: 8px; }

    .attachment-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
      margin-top: 8px;
    }

    .attachment {
      padding: 10px;
      background: #fff;
      border: 1px solid var(--border);
      border-radius: 10px;
      font-size: 13px;
      overflow-wrap: anywhere;
    }

    .attachment-title { font-weight: 700; margin-bottom: 4px; }
    .attachment img { display: block; max-width: 100%; margin: 8px 0; border: 1px solid var(--border); border-radius: 7px; }
    .attachment video { display: block; max-width: 100%; margin: 8px 0; border-radius: 7px; }
    .attachment-link { margin-top: 6px; }
    .attachment-preview { margin-top: 8px; }
    .attachment-preview summary { cursor: pointer; font-size: 12px; color: var(--accent); font-weight: 600; }

    .muted { color: var(--muted); font-size: 13px; }
    .global-errors { margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--border); }
    .global-errors h2 { margin-top: 0; color: var(--failed); }

    .empty-state {
      padding: 36px 20px;
      text-align: center;
      color: var(--muted);
      background: var(--surface-muted);
      border: 1px dashed #cbd5e1;
      border-radius: 12px;
    }

    .footer {
      margin-top: 26px;
      text-align: center;
      color: var(--muted);
      font-size: 12px;
    }

    @media (max-width: 700px) {
      .container { width: min(100% - 24px, 1440px); padding-top: 16px; }
      .hero { padding: 22px; border-radius: 16px; }
      .panel { padding: 18px 16px; }
      .test-card > summary { padding: 14px; }
      .test-body { padding: 16px 14px 20px; }
      .test-stats { justify-content: flex-start; }
    }

    @media print {
      body { background: #fff; }
      .controls, .controls-actions { display: none; }
      .panel, .summary-card, .test-card { box-shadow: none; }
      .test-card { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main class="container">
    <header class="hero">
      <div>
        <h1>${escapeHtml(meta.title)}</h1>
        <p class="hero-subtitle">Detailed Playwright execution report with test results, attempts, steps, errors, attachments, and timing.</p>
      </div>
      <div class="hero-side">
        <span class="badge ${reportClass}">Run ${escapeHtml(runStatusLabel(meta.status))}</span>
        <div class="hero-meta">Generated ${escapeHtml(formatDateTime(meta.generatedAt))}</div>
      </div>
    </header>

    <section class="summary-grid" aria-label="Test summary">
      <article class="summary-card">
        <span class="label">Total tests</span>
        <span class="value">${counts.total}</span>
        <span class="hint">${meta.testFiles.length} test file${meta.testFiles.length === 1 ? '' : 's'}</span>
      </article>
      <article class="summary-card tone-passed">
        <span class="label">Passed</span>
        <span class="value">${counts.passed}</span>
        <span class="hint">Successful tests</span>
      </article>
      <article class="summary-card tone-failed">
        <span class="label">Failed</span>
        <span class="value">${counts.failed}</span>
        <span class="hint">Unexpected failures</span>
      </article>
      <article class="summary-card tone-skipped">
        <span class="label">Skipped</span>
        <span class="value">${counts.skipped}</span>
        <span class="hint">Not executed</span>
      </article>
      <article class="summary-card tone-flaky">
        <span class="label">Flaky</span>
        <span class="value">${counts.flaky}</span>
        <span class="hint">Passed after retry</span>
      </article>
      <article class="summary-card tone-accent">
        <span class="label">Run duration</span>
        <span class="value">${formatDuration(meta.duration)}</span>
        <span class="hint">${workersUsed} worker${workersUsed === 1 ? '' : 's'} used</span>
      </article>
    </section>

    <section class="panel">
      <h2>Run information</h2>
      <dl class="meta-grid">
        <div class="meta-item"><dt>Run status</dt><dd><span class="badge ${reportClass}">${escapeHtml(runStatusLabel(meta.status))}</span></dd></div>
        <div class="meta-item"><dt>Started</dt><dd>${escapeHtml(formatDateTime(meta.startTime))}</dd></div>
        <div class="meta-item"><dt>Finished</dt><dd>${escapeHtml(formatDateTime(meta.endedAt))}</dd></div>
        <div class="meta-item"><dt>Duration</dt><dd>${formatDuration(meta.duration)}</dd></div>
        <div class="meta-item"><dt>Playwright</dt><dd>${escapeHtml(meta.playwrightVersion)}</dd></div>
        <div class="meta-item"><dt>Projects</dt><dd>${escapeHtml(meta.projects)}</dd></div>
        <div class="meta-item"><dt>Workers</dt><dd>${workersUsed} used · max ${meta.workers} configured</dd></div>
        <div class="meta-item"><dt>Test files</dt><dd>${testFilesHtml}</dd></div>
        <div class="meta-item"><dt>Config file</dt><dd>${escapeHtml(meta.configFile)}</dd></div>
        <div class="meta-item"><dt>Project directory</dt><dd>${escapeHtml(meta.rootDir)}</dd></div>
        <div class="meta-item"><dt>Test directory</dt><dd>${escapeHtml(meta.testDir)}</dd></div>
        <div class="meta-item"><dt>Command line</dt><dd><code>${escapeHtml(meta.commandLine)}</code></dd></div>
        <div class="meta-item"><dt>Environment</dt><dd>Node ${escapeHtml(meta.nodeVersion)} · ${escapeHtml(meta.platform)}</dd></div>
      </dl>
      ${globalErrorsHtml}
    </section>

    <section class="panel">
      <h2>Test results <span class="muted">(<span id="visible-count">${counts.total}</span> shown)</span></h2>
      <div class="controls">
        <div class="filters" role="group" aria-label="Filter by status">
          ${filters
            .map(
              (filter) =>
                `<button type="button" class="filter-btn${filter.key === 'all' ? ' active' : ''}" data-filter="${filter.key}" aria-pressed="${filter.key === 'all' ? 'true' : 'false'}">${filter.label} (${filter.count})</button>`,
            )
            .join('\n          ')}
        </div>
        <input id="test-search" class="search-input" type="search" placeholder="Search tests, files, projects, tags, errors..." aria-label="Search tests">
        <div class="controls-spacer"></div>
        <div class="controls-actions">
          <button type="button" class="action-btn" id="expand-all">Expand all</button>
          <button type="button" class="action-btn" id="collapse-all">Collapse all</button>
        </div>
      </div>
      <div id="test-list">
        ${testCards || '<div class="empty-state">No tests were found in this run.</div>'}
      </div>
      <div id="empty-state" class="empty-state" hidden>No tests match the current search and status filter.</div>
    </section>

    <footer class="footer">
      Generated by the custom detailed HTML reporter · ${escapeHtml(meta.title)}
    </footer>
  </main>

  <script>
    (function () {
      var cards = Array.prototype.slice.call(document.querySelectorAll('.test-card'));
      var filterButtons = Array.prototype.slice.call(document.querySelectorAll('.filter-btn'));
      var searchInput = document.getElementById('test-search');
      var visibleCount = document.getElementById('visible-count');
      var emptyState = document.getElementById('empty-state');
      var expandAllButton = document.getElementById('expand-all');
      var collapseAllButton = document.getElementById('collapse-all');
      var activeStatus = 'all';

      function applyFilters() {
        var query = searchInput.value.trim().toLowerCase();
        var visible = 0;

        cards.forEach(function (card) {
          var statusMatches = activeStatus === 'all' || card.dataset.status === activeStatus;
          var searchMatches = !query || (card.dataset.search || '').indexOf(query) !== -1;
          var show = statusMatches && searchMatches;
          card.hidden = !show;
          if (show) visible += 1;
        });

        visibleCount.textContent = String(visible);
        emptyState.hidden = visible !== 0;
      }

      filterButtons.forEach(function (button) {
        button.addEventListener('click', function () {
          activeStatus = button.dataset.filter || 'all';
          filterButtons.forEach(function (candidate) {
            var isActive = candidate === button;
            candidate.classList.toggle('active', isActive);
            candidate.setAttribute('aria-pressed', isActive ? 'true' : 'false');
          });
          applyFilters();
        });
      });

      searchInput.addEventListener('input', applyFilters);

      expandAllButton.addEventListener('click', function () {
        cards.forEach(function (card) {
          if (!card.hidden) card.open = true;
        });
      });

      collapseAllButton.addEventListener('click', function () {
        cards.forEach(function (card) {
          card.open = false;
        });
      });

      applyFilters();
    })();
  </script>
</body>
</html>`;
}

class DetailedHtmlReporter implements Reporter {
  private readonly options: DetailedHtmlReporterOptions;
  private config!: FullConfig;
  private rootSuite!: Suite;
  private readonly globalErrors: TestError[] = [];

  constructor(options: DetailedHtmlReporterOptions = {}) {
    this.options = options;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.config = config;
    this.rootSuite = suite;
  }

  onError(error: TestError): void {
    this.globalErrors.push(error);
  }

  onEnd(result: FullResult): void {
    const projectRoot = getProjectRoot(this.config);
    const outputFile = path.resolve(
      projectRoot,
      this.options.outputFile ?? 'reports/test-report.html',
    );
    const reportDirectory = path.dirname(outputFile);
    const tests = this.rootSuite
      .allTests()
      .map((test) => buildTestEntry(test, this.config, reportDirectory))
      .sort(
        (first, second) =>
          first.file.localeCompare(second.file) ||
          first.line - second.line ||
          first.project.localeCompare(second.project) ||
          first.title.localeCompare(second.title),
      );

    const testFiles = Array.from(new Set(tests.map((test) => test.file))).sort();
    const configFile = this.config.configFile
      ? relativeToProjectRoot(this.config, this.config.configFile)
      : '—';
    const projects =
      this.config.filteredProjects
        .map((project) => {
          const browserName = project.use.browserName
            ? ` (${String(project.use.browserName)})`
            : '';
          return `${project.name}${browserName}`;
        })
        .join(', ') || '—';

    const meta: ReportMeta = {
      title: this.options.title ?? 'Playwright Test Report',
      status: result.status,
      startTime: result.startTime,
      endedAt: new Date(result.startTime.getTime() + result.duration),
      generatedAt: new Date(),
      duration: result.duration,
      playwrightVersion: this.config.version,
      workers: this.config.workers,
      projects,
      testFiles,
      configFile,
      rootDir: projectRoot,
      testDir: this.config.rootDir,
      commandLine: this.config.argv.join(' '),
      platform: `${os.type()} ${os.release()} (${os.arch()})`,
      nodeVersion: process.version,
      globalErrors: [...this.globalErrors],
    };

    try {
      fs.mkdirSync(reportDirectory, { recursive: true });
      fs.writeFileSync(outputFile, renderHtml(meta, tests), 'utf8');
      console.log(
        `\nDetailed HTML report: ${path.relative(process.cwd(), outputFile)}`,
      );
    } catch (error) {
      console.error(`Failed to write detailed HTML report to ${outputFile}:`, error);
    }
  }
}

export default DetailedHtmlReporter;
