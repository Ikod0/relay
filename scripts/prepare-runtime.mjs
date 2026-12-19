import {mkdir,copyFile} from 'node:fs/promises';
const groups={
 asr:['node_modules/@huggingface/transformers/dist/',['ort-wasm-simd-threaded.jsep.mjs','ort-wasm-simd-threaded.jsep.wasm']],
 pocket:['node_modules/onnxruntime-pocket/dist/',['ort.min.mjs','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']]
};
for(const [name,[from,files]] of Object.entries(groups)){
 const to='public/runtime/'+name+'/';await mkdir(to,{recursive:true});
 for(const file of files)await copyFile(from+file,to+file);
}
