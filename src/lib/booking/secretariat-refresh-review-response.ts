import "server-only";

const headers={"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","Vary":"Cookie",
  "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow","Referrer-Policy":"no-referrer"};
export const refreshReviewResponse=(body:unknown,status:number)=>Response.json(body,{status,headers});

/** Enforce uncached responses even if the session resolver or DB throws. */
export async function protectRefreshReviewResponse(action:()=>Promise<Response>):Promise<Response> {
  try {
    const original=await action(),out=new Headers(original.headers);
    for(const [key,value] of Object.entries(headers))out.set(key,value);
    return new Response(original.body,{status:original.status,statusText:original.statusText,headers:out});
  } catch{return refreshReviewResponse({error:"Nicht verfügbar"},403);}
}
