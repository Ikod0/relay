// A length-prefixed index followed by ONNX blobs. Slicing a File avoids
// reading the full pack into memory. The index never drives network requests.
const magic='relay-weights-v1';
const maxIndex=65536;
export function packWeights(weights){
  const entries=[...weights].map(([url,blob])=>[url,blob.size]);
  if(!entries.length)throw Error('Load models before saving a pack.');
  const index=new TextEncoder().encode(JSON.stringify({magic,entries}));
  if(index.length>maxIndex)throw Error('Model index too large.');
  const size=new DataView(new ArrayBuffer(4));
  size.setUint32(0,index.length);
  return new Blob([size,index,...weights.values()],{type:'application/octet-stream'});
}
export async function unpackWeights(file){
  const invalid=()=>new Error('Choose a complete .relay file saved by Relay.');
  if(file.size<5)throw invalid();
  const length=new DataView(await file.slice(0,4).arrayBuffer()).getUint32(0);
  if(!length||length>maxIndex||length+4>=file.size)throw invalid();
  let index;
  try{index=JSON.parse(await file.slice(4,4+length).text())}catch{throw invalid()}
  if(index?.magic!==magic||!Array.isArray(index.entries)||index.entries.length>32)throw invalid();
  const out=new Map();
  let start=4+length;
  for(const entry of index.entries){
    if(!Array.isArray(entry)||entry.length!==2)throw invalid();
    const [url,size]=entry;
    if(typeof url!=='string'||!url.endsWith('.onnx')||out.has(url)||
      !Number.isSafeInteger(size)||size<=0||start+size>file.size)throw invalid();
    out.set(url,file.slice(start,start+size));
    start+=size;
  }
  if(start!==file.size)throw invalid();
  return out;
}
