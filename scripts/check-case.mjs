import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditNetlist } from '../src/audit.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const safe=path=>{
  const target=resolve(root,path),rel=relative(root,target);
  if(!rel||rel.startsWith('..')||isAbsolute(rel))throw new Error('Case path must be inside the repository');
  return target;
};
const read=path=>JSON.parse(readFileSync(safe(path),'utf8'));
const subset=(actual,expected)=>Array.isArray(expected)
  ?Array.isArray(actual)&&actual.length===expected.length&&expected.every((v,i)=>subset(actual[i],v))
  :expected&&typeof expected==='object'
    ?actual&&Object.entries(expected).every(([k,v])=>subset(actual[k],v))
    :actual===expected;

try {
  const id=process.argv[2];
  if(!/^case-\d{2}$/.test(id||''))throw new Error('Usage: node scripts/check-case.mjs case-01');
  const manifest=read(`tests/cases/${id}.json`);
  if(manifest.id!==id)throw new Error('Case identifier mismatch');
  const expected=read(manifest.expected);
  if(expected.caseId!==id||!Array.isArray(expected.expectedFindings)||!expected.expectedFindings.length)
    throw new Error('A case must declare nonempty diagnostic expectations');
  const report=auditNetlist(readFileSync(safe(manifest.input),'utf8'),read(manifest.config));
  const missing=expected.expectedFindings.filter(e=>!report.findings.some(f=>subset(f,e)));
  const unexpected=report.findings.filter(f=>!expected.expectedFindings.some(e=>subset(f,e)));
  // A case may pin down how much of the netlist was actually reviewed, so a
  // narrowed reviewScope cannot turn a failing case green by skipping parts.
  // A narrowed run must also declare its scale: otherwise the case is rejected.
  const coverageMismatch=expected.coverage?!subset(report.coverage,expected.coverage):report.coverage.skippedComponents>0;
  const passed=!missing.length&&!unexpected.length&&!report.unverified.length&&!coverageMismatch;
  const result={caseId:id,generatedAt:new Date().toISOString(),status:passed?'PASSED':'FAILED',
    reason:passed?'Expected diagnostic matched within the declared scope'
      :coverageMismatch&&!expected.coverage?'A narrowed review must declare expected coverage in the case file'
      :'Expected diagnostic missing, unexpected findings, unresolved evidence, or coverage mismatch',
    input:manifest.input,provenance:read(manifest.provenance),expected,missing,unexpected,coverageMismatch,report,
    limitation:'This is a diagnostic comparison against saved or hand-authored fixtures; it does not execute a model or perform live EDA repair.'};
  mkdirSync(resolve(root,'out/cases'),{recursive:true});
  writeFileSync(resolve(root,`out/cases/${id}.result.json`),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result,null,2));
  process.exitCode=passed?0:2;
}catch(error){console.error(error.message);process.exitCode=1;}
