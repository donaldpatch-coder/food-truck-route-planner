// Backup copy for the shared AVAVIC Events importer. Public, attributed fixtures only.
exports.handler=async ({httpMethod,queryStringParameters})=>{
  const slug=queryStringParameters?.league
  if(httpMethod!=="GET"||!["nfl","nba","nhl-ice-hockey"].includes(slug))return {statusCode:400,body:"Choose a supported league"}
  try{
    const source="https://sporting-events.org/data/"+slug
    const response=await fetch(source+".json",{redirect:"error",signal:AbortSignal.timeout(8500),headers:{Accept:"application/json","User-Agent":"AVAVIC-Events/1.0 (+https://avavic.com)"}})
    if(!response.ok)return {statusCode:502,body:"Schedule service HTTP "+response.status}
    const data=await response.json()
    if(data.source!==source+"/"||!Array.isArray(data.events)||!data.generated)throw Error()
    return {statusCode:200,headers:{"Content-Type":"application/json","Cache-Control":"public, max-age=900","Netlify-CDN-Cache-Control":"public, s-maxage=2700, stale-if-error=86400"},body:JSON.stringify(data)}
  }catch{return {statusCode:503,body:"Schedule temporarily unavailable"}}
}
