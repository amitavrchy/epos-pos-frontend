import {useEffect,useRef,useState} from 'react'
import {Modal} from '../components/ui'
type Detector={detect:(input:HTMLVideoElement)=>Promise<{rawValue:string}[]>}

export function Camera({onCode,onClose}:{onCode:(v:string)=>void;onClose:()=>void}){
 const video=useRef<HTMLVideoElement>(null)
 const [error,setError]=useState('')
 useEffect(()=>{
 let stopped=false
 let stream:MediaStream|undefined
 let timer=0
 const stop=()=>{stopped=true;clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop())}
 async function start(){
 const Constructor=(window as unknown as {BarcodeDetector?:new()=>Detector}).BarcodeDetector
 if(!Constructor||!navigator.mediaDevices?.getUserMedia)throw Error('Camera scanning needs a supported browser on HTTPS or localhost. Use the scanner or type a barcode.')
 const detector=new Constructor()
 stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}})
 const el=video.current
 if(stopped||!el)return stop()
 el.srcObject=stream
 await el.play()
 const read=async()=>{
 if(stopped)return
 try{
 const [code]=await detector.detect(el)
 if(stopped)return
 if(code?.rawValue){stop();onCode(code.rawValue);return}
 timer=window.setTimeout(()=>void read(),180)
 }catch{if(!stopped)setError('Could not read camera. Try a handheld scanner.');stop()}
 }
 void read()
 }
 void start().catch(e=>{if(!stopped)setError(e.message);stop()})
 return stop
 },[onCode])
 return <Modal title="Scan barcode" onClose={onClose}>{error?<p>{error}</p>:<video ref={video} playsInline muted style={{width:'100%'}}/>}</Modal>
}

export function SystemSettings({id}:{id:string}){
 const key='system:'+id+':'
 return <fieldset><legend>System</legend>
 {Object.entries({promotions:'Live calculate promotions',camera:'Camera barcode scanning (supported terminals)'}).map(([k,label])=><label key={k}><input type="checkbox" defaultChecked={localStorage.getItem(key+k)==='on'||(k==='promotions'&&localStorage.getItem(key+k)===null)} onChange={e=>localStorage.setItem(key+k,e.target.checked?'on':'off')}/>{label}</label>)}
 <p>With live calculation off, promotions appear at payment.</p></fieldset>
}
