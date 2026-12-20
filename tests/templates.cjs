const fs=require('fs')
for(const [key,i,x,y,w,h,t] of [
 ['lot',2,288,255,36,17,100],['tip',1,1390,474,86,15,104],['detail',6,588,318,86,17,133],['list',7,1197,254,80,17,104],
 ['sale',8,1139,906,105,21,130],['crush',3,830,151,245,23,184],['recipe',4,289,9,99,21,184],
 ['buy',6,823,429,73,15,147],['footer',3,980,851,248,18,142]
]){
 let b=fs.readFileSync('../../work/scan/'+i+'.raw'),stride=b.readInt32LE(0),out=[]
 for(let j=0;j<h;j++)for(let k=0;k<w;k++)out.push(b[8+4*((j+y)*stride+x+k)+1])
 fs.writeFileSync('src/'+key+'.gray',Buffer.from([w,h,t,...out]))
}



