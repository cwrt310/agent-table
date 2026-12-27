// Public display names for the local workspace. Configure before the first meeting.
// Keep names used by existing meetings. Restart the server and refresh the page after editing.
export const team=Object.freeze(['成员甲','成员乙','成员丙']);
if(!team.length||new Set(team).size!==team.length||team.some(n=>
 typeof n!=='string'||!n.trim()||n!==n.trim()||n.length>64||/[\x00-\x1f\x7f]/.test(n)||
 ['协调人','本人'].includes(n)||n.startsWith('模型·'))){
 throw Error('常驻成员须有不同的有效署名，不能占用协调人、本人或模型署名。');
}
