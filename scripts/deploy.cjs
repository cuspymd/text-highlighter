const fs = require('fs');
const path = require('path');

const sourceDir = path.resolve(__dirname, '..');
const deployDir = path.join(sourceDir, 'dist');
const firefoxDeployDir = path.join(sourceDir, 'dist-firefox');

// Get target browser from command line args
const targetBrowser = process.argv[2] || 'chrome';
if (!['chrome', 'firefox'].includes(targetBrowser)) {
  console.error(`Error: unknown browser "${targetBrowser}" (expected chrome or firefox)`);
  process.exit(1);
}

// List of files required for deployment
const filesToCopy = [
  'background.js',
  'popup.html',
  'popup.js',
  'settings.html',
  'settings.js',
  'styles.css',
  'pages-list.html',
  'pages-list.js',
  'onboarding.html',
  'onboarding.js',
];

// Manifest file selection based on target browser
const manifestFile = targetBrowser === 'firefox' ? 'manifest-firefox.json' : 'manifest.json';

const directoriesToCopy = [
  'background',
  'content-scripts',
  '_locales',
  'images',
  'shared',
  'constants'
];

// Select deployment directory based on target browser
const currentDeployDir = targetBrowser === 'firefox' ? firefoxDeployDir : deployDir;

// Remove previous deployment directory
if (fs.existsSync(currentDeployDir)) {
  fs.rmSync(currentDeployDir, { recursive: true, force: true });
}

// Create deployment directory
fs.mkdirSync(currentDeployDir);

// File copy helper
function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  console.log(`Copied: ${path.relative(sourceDir, dest)}`);
}

// Directory copy helper
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      copyFile(srcPath, destPath);
    }
  }
}

// Anything listed here that is missing is collected rather than skipped: a
// package without it would install and then fail in the browser, and the
// release zip is built from this directory.
const missing = [];

// Copy manifest file
const manifestSrc = path.join(sourceDir, manifestFile);
const manifestDest = path.join(currentDeployDir, 'manifest.json');
if (fs.existsSync(manifestSrc)) {
  copyFile(manifestSrc, manifestDest);
} else {
  missing.push(manifestFile);
}

// Copy files
for (const file of filesToCopy) {
  const src = path.join(sourceDir, file);
  const dest = path.join(currentDeployDir, file);
  if (fs.existsSync(src)) {
    copyFile(src, dest);
  } else {
    missing.push(file);
  }
}

// Copy directories
for (const dir of directoriesToCopy) {
  const src = path.join(sourceDir, dir);
  const dest = path.join(currentDeployDir, dir);
  if (fs.existsSync(src)) {
    copyDir(src, dest);
  } else {
    missing.push(`${dir}/`);
  }
}

if (missing.length > 0) {
  console.error(`\nError: the ${targetBrowser} build is missing ${missing.length} required item(s):`);
  missing.forEach(item => console.error(`  - ${item}`));
  process.exit(1);
}

console.log(`\nDeploy completed to: ${path.relative(sourceDir, currentDeployDir)}`);
if (targetBrowser === 'firefox') {
  console.log('You can now load the extension from the "dist-firefox" directory in Firefox');
  console.log('Go to about:debugging -> This Firefox -> Load Temporary Add-on');
} else {
  console.log('You can now load the extension from the "dist" directory in Chrome');
  console.log('Go to chrome://extensions -> Enable Developer mode -> Load unpacked');
}
