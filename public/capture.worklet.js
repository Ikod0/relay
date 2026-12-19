class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {super(); this.n=Math.round(sampleRate*.02);this.frame=new Float32Array(this.n);this.offset=0;}
  process(inputs,outputs) {
    const input=inputs[0]?.[0], output=outputs[0]?.[0];
    output?.fill(0);
    if(!input) return true;
    for(const x of input){this.frame[this.offset++]=x;if(this.offset===this.n){const frame=this.frame;this.port.postMessage(frame,[frame.buffer]);this.frame=new Float32Array(this.n);this.offset=0;}}
    return true;
  }
}
registerProcessor("capture", CaptureProcessor);
