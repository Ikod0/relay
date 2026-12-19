import {readdir,writeFile} from 'node:fs/promises';
const assets=(await readdir('dist/assets')).filter(f=>/\.(js|css)$/.test(f)).map(f=>'./assets/'+f);
await writeFile('dist/precache.json',JSON.stringify(assets));
