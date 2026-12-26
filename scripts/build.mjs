import { cp, copyFile, link, mkdir, readdir, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const dependencies = join(root, 'node_modules');
const tesseract = join(dependencies, 'tesseract.js');
const core = join(dependencies, 'tesseract.js-core');
const human = join(dependencies, '@vladmandic/human');
const opencv = join(dependencies, '@techstark/opencv-js');

async function copy(source, target) {
  const destination = join(dist, target);
  await mkdir(dirname(destination), { recursive: true });
  const [original, existing] = await Promise.all([stat(source), stat(destination).catch(() => undefined)]);
  if (existing?.dev === original.dev && existing.ino === original.ino) return;
  if (existing) await unlink(destination);
  try {
    await link(source, destination);
  } catch {
    await copyFile(source, destination);
  }
}

await rm(dist, { recursive: true, force: true });
await cp(join(root, 'src'), dist, { recursive: true });
await Promise.all([
  copy(join(tesseract, 'dist/tesseract.esm.min.js'), 'vendor/tesseract.esm.min.js'),
  copy(join(tesseract, 'dist/worker.min.js'), 'vendor/worker.min.js'),
  copy(join(tesseract, 'dist/worker.min.js.LICENSE.txt'), 'vendor/worker.min.js.LICENSE.txt'),
  copy(join(tesseract, 'LICENSE.md'), 'vendor/tesseract-LICENSE.txt'),
  copy(join(core, 'LICENSE'), 'vendor/core/LICENSE'),
  copy(join(opencv, 'dist/opencv.js'), 'vendor/opencv.js'),
  copy(join(opencv, 'LICENSE'), 'vendor/opencv-LICENSE.txt'),
  copy(join(human, 'dist/human.esm.js'), 'vendor/human.esm.js'),
  copy(join(human, 'LICENSE'), 'vendor/human-LICENSE.txt'),
  copy(join(human, 'models/models.json'), 'vendor/models/models.json'),
  copy(join(dependencies, '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'), 'vendor/lang/eng.traineddata.gz'),
  ...['blazeface', 'facemesh', 'faceres'].flatMap((model) => ['.json', '.bin'].map((extension) => {
    const name = model + extension;
    return copy(join(human, 'models', name), 'vendor/models/' + name);
  })),
  ...(await readdir(core)).filter((file) => /-lstm\.wasm(?:\.js)?$/.test(file)).map((file) => (
    copy(join(core, file), 'vendor/core/' + file)
  )),
]);
console.log('Built the local prototype in dist.');
