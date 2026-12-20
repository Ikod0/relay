import {readdir,writeFile,appendFile} from 'node:fs/promises';
const assets=(await readdir('dist/assets')).filter(f=>/\.(js|css)$/.test(f)).map(f=>'./assets/'+f);
await writeFile('dist/precache.json',JSON.stringify(assets));
// A changed worker triggers installation of each build's offline shell.
await appendFile('dist/sw.js','\n// '+assets.join(' ')+'\n');
