// Transporte HTTP das chamadas OAuth. Em produção é o fetch nativo; os testes substituem por provedores simulados.
let impl = (url, init) => fetch(url, init);

function setHttpClient(fn) {
  impl = fn;
}

function resetHttpClient() {
  impl = (url, init) => fetch(url, init);
}

function request(url, init) {
  return impl(url, init);
}

module.exports = { request, setHttpClient, resetHttpClient };
