ObjC.import('AppKit');
function run(argv) {
  var apps=$.NSWorkspace.sharedWorkspace.runningApplications;
  var rows=[];
  for(var i=0;i<apps.count;i++){
    var a=apps.objectAtIndex(i);
    if(Number(a.activationPolicy)!==0||a.terminated)continue;
    var date=a.launchDate;
    if(!date||date.isNil())continue;
    rows.push({pid:Number(a.processIdentifier),identity:String(Math.round(Number(date.timeIntervalSince1970)*1000)),name:ObjC.unwrap(a.localizedName)||'Application',frontmost:Boolean(a.active)});
  }
  if(argv[0]==='list')return JSON.stringify(rows);
  if(argv[0]!=='activate'||argv.length!==3)throw Error('Invalid operation');
  var match=rows.filter(function(r){return String(r.pid)===argv[1]&&r.identity===argv[2];})[0];
  if(!match)throw Error('Application no longer matches');
  var app=$.NSRunningApplication.runningApplicationWithProcessIdentifier(match.pid);
  if(!app||app.isNil()||app.terminated||String(Math.round(Number(app.launchDate.timeIntervalSince1970)*1000))!==match.identity)throw Error('Application changed');
  return JSON.stringify({requested:Boolean(app.activateWithOptions(0))});
}