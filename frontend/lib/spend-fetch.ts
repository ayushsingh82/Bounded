/** fetch() for routes that spend: asks for the access code once when the server wants one. */
export async function spendFetch(url: string, init: RequestInit): Promise<Response> {
  const send = () => {
    const headers = new Headers(init.headers);
    const code = sessionStorage.getItem("bounded.code");
    if (code) headers.set("x-access-code", code);
    return fetch(url, { ...init, headers });
  };
  const res = await send();
  if (res.status !== 401) return res;
  const code = window.prompt("This vault is protected. Enter the access code to spend:");
  if (!code) return res;
  sessionStorage.setItem("bounded.code", code);
  return send();
}
