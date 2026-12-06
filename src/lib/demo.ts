import { boundsOf, type Dataset, type Projection } from "./data";
const names=["CD4 T cells","CD8 T cells","B cells","CD14 Monocytes","NK cells","Dendritic cells","FCGR3A Monocytes","Platelets"];
export function demoDataset(cells=100_000):Dataset {
  return {id:-cells,name:"PBMC · 合成演示",path:"demo",bytes:0,cells,genes:8,geneNames:["CD3D","CD8A","MS4A1","LYZ","NKG7","PPBP","FCGR3A","IL7R"],projections:["X_umap","X_tsne"],groupings:["cell_type"],hasSpatial:true,demo:true};
}
export function demoProjection(n:number,key:string):Projection {
  let seed=62831;
  const random=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return (seed+1)/4294967297;};
  const x=new Float32Array(n),y=new Float32Array(n),codes=new Uint32Array(n),rows=new Uint32Array(n);
  const centers=[[-3,3],[-1,3.8],[3,2],[1.2,-.2],[-2.8,-2.2],[4,-2],[0,-3],[-4.8,0]];
  const categories=names.map(name=>({name,count:0}));
  for(let i=0;i<n;i++){
    const k=Math.floor(random()*8),a=random()*Math.PI*2,r=Math.sqrt(-2*Math.log(random()))*.44;
    let px=centers[k][0]+Math.cos(a)*r*(k%2?1.1:.7),py=centers[k][1]+Math.sin(a)*r*(k%2?.65:1.1);
    if(key==="spatial"){px=500+px*70;py=400+py*65;}else if(key==="X_tsne"){const prev=px;px=px*.8-py*.3;py=py*.9+prev*.4;}
    x[i]=px;y[i]=py;codes[i]=k;rows[i]=i;categories[k].count++;
  }
  return {key,x,y,codes,rows,categories,total:n,invalid:0,bounds:boundsOf(x,y)};
}
export function demoExpression(n:number,gene:string):Float32Array {
  let seed=1;for(const c of gene)seed+=c.charCodeAt(0);
  const out=new Float32Array(n);for(let i=0;i<n;i++)out[i]=Math.max(0,Math.sin(i*.00071+seed)*1.8+Math.cos(i*.031+seed)*.6);return out;
}
