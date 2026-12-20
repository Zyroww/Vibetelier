const assert=require("node:assert/strict"),fs=require("fs"),{parse,amount}=require("../src/ui/scan.js");
const samples=[
 ["tip",["Ceinture de Grouillot",10919]],
 ["tip",["Relique d'Incarnam",125],["Relique d'Incarnam",375,3]],
 ["crush",["Ceinture de Grouillot",10919],["Ceinture de Grouillot",15335]],
 ["tip",["Ceinture de Grouillot",10919]],
 null,
 ["detail",...[124,107,1197,12288,129990].map((n,i)=>["Rune Age",n,[1,1,10,100,1000][i]])],
 ["list",...["Age","Cha","Cri","Do","Do Air","Do Cri","Do Eau","Do Feu"].map((n,i)=>["Rune "+n,[124,128,3049,1738,1675,2015,1648,1669][i]])],
 ["sale",["Rune Ini",998],["Rune Fo",142],["Rune Fo",142]],
 ["detail",...[11,98,177,1858,10842].map((n,i)=>["Avoine",n,[1,1,10,100,1000][i]])],
 ["list",...["Antennes du Cafard Fadet","Argent","Aubergine","Avoine","Avoine Aurifère","Avoine Magique","Bananagrume","Bauxite"].map((n,i)=>[n,[1173,531,251,11,9168,1335,2986,64][i]])]
];
let count=0;
for(const i of [1,2,3,4,6,7,8,9,10,12,13,14,15,17,18,19,20,22]){
 const n=i<12?i:i===22?10:i-11;
 const [kind,...expected]=samples[n-1];
 const data=JSON.parse(fs.readFileSync(__dirname+"/../../../work/scan/"+i+".json"));
 const result=parse(data);
 assert.equal(result.kind,kind);
 assert.deepEqual(result.records.map(r=>[r.name.toLowerCase(),r.value,r.pack]),expected.map(([name,v,k=1])=>[name.toLowerCase(),v,k]),"image "+i);
 if(n===3)assert.equal(result.records[0].coef,159);
 if(n===2)assert.equal(result.target,"Bottes de l'Aventurier");
 if(n===4)assert.equal(result.target,"Ceinture de Grouillot");
 if(kind==="detail")assert.deepEqual(result.records.map(r=>r.type),["mean","unit","lot","lot","lot"]);
 count+=expected.length;
}
for(const v of ["1 23","12.5","99999999999","-5","20 K","1O0","0"])assert.equal(amount(v),null);
assert.equal(amount("1 234 567"),1234567);
assert.equal(parse({kind:"tip",reads:[["Fer","123"],["Fer","23"],["Fer",""]]}).records.length,0);
console.log(count+" montants et lots vérifiés.");
