// Verifies exported GLBs against the style guide. Usage: node models/check.mjs [piece...]
import fs from 'node:fs';
const spec={pawn:[.735,.285],rook:[.86,.32],knight:[.98,.33],bishop:[1.08,.32],queen:[1.28,.35],king:[1.45,.36]};
let bad=0;
for(const p of process.argv.slice(2).length?process.argv.slice(2):Object.keys(spec)){
 const f=`public/models/${p}.glb`,b=fs.readFileSync(f),n=b.readUInt32LE(12),j=JSON.parse(b.subarray(20,20+n));
 const min=[9,9,9],max=[-9,-9,-9];let tris=0;const slots=new Set();
 for(const node of j.nodes){if(node.mesh==null)continue;const t=node.translation||[0,0,0];
  if(node.rotation||node.scale||node.matrix)console.log(p,'node has rotation/scale',node.name);
  for(const q of j.meshes[node.mesh].primitives){const a=j.accessors[q.attributes.POSITION];tris+=(q.indices!=null?j.accessors[q.indices].count:a.count)/3;
   slots.add(j.materials?.[q.material]?.name);if(!q.attributes.NORMAL)console.log(p,'no normals');
   for(let i=0;i<3;i++){min[i]=Math.min(min[i],a.min[i]+t[i]);max[i]=Math.max(max[i],a.max[i]+t[i])}}}
 const [h,r]=spec[p],e=[];
 if(Math.abs(min[1])>.005)e.push('base not at y=0');if(Math.abs(max[1]-h)>.04)e.push('height should be '+h);
 for(const v of[-min[0],max[0],-min[2],max[2]])if(v>r+.02)e.push('wider than '+r);
 if(tris>12000)e.push('over 12000 tris');for(const s of slots)if(!['body','trim','felt','accent'].includes(s))e.push('bad slot '+s);
 if(!slots.has('body'))e.push('no body slot');if(b.length>700e3)e.push('over 700 KB');
 console.log(p,e.length?'FAIL '+[...new Set(e)].join(', '):'OK',{min,max,tris,kb:b.length>>10,slots:[...slots]});bad+=e.length;}
process.exit(bad?1:0);
