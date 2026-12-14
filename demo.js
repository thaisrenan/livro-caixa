// Modo demonstração: dados de exemplo inventados, montados a partir da data de hoje.
// Nada aqui é salvo nem enviado ao servidor; as mudanças ficam só na memória até fechar ou sair.
(() => {
  const pad = (n) => String(n).padStart(2, "0");
  const ymOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const shift = (ym, k) => { const [y, m] = ym.split("-").map(Number); return ymOf(new Date(y, m - 1 + k, 1)); };
  const lastBiz = (ym) => { const [y, m] = ym.split("-").map(Number); const d = new Date(y, m, 0); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1); return d; };
  let seq = 0;
  const id = () => "demo" + (++seq).toString(36);

  function data() {
    const t0 = new Date(); t0.setHours(0, 0, 0, 0);
    const cur = ymOf(t0), months = {};
    const add = (ym, it) => (months[ym] = months[ym] || []).push({ id: id(), ...it });
    const past = (ym, day) => { const [y, m] = ym.split("-").map(Number); return new Date(y, m - 1, day) <= t0; };
    const CARD_A = "Crédito Laranja", CARD_B = "Crédito Azul", DEB = "Débito";
    // 3 meses para trás e 12 para a frente (salário e contas fixas), para a previsão dos 12 meses ficar completa
    for (let k = -3; k <= 12; k++) {
      const ym = shift(cur, k), pay = lastBiz(ym), paidOut = pay <= t0, old = k <= -1;
      // salário e contas do dia do salário
      add(ym, { kind: "in", desc: "Salário", amount: 520000, day: pay.getDate(), paid: true, cat: "Salário", group: "dg-sal" });
      add(ym, { kind: "fixed", desc: "Aluguel", amount: 180000, renan: 90000, method: "Boleto", adv: false, cat: "Moradia", group: "dg-alu", paid: paidOut, renanPaid: old });
      add(ym, { kind: "fixed", desc: "Luz", amount: 17840, renan: 8920, method: "Boleto", adv: false, cat: "Moradia", group: "dg-luz", paid: paidOut, renanPaid: old });
      add(ym, { kind: "fixed", desc: "Internet", amount: 11000, method: "Boleto", adv: false, cat: "Celular e internet", group: "dg-net", paid: paidOut });
      add(ym, { kind: "fixed", desc: "Streaming", amount: 3990, method: CARD_A, cat: "Assinaturas", group: "dg-str", paid: paidOut });
      // parcelado: notebook em 6x no cartão azul, começando há 2 meses
      const n = k + 3; if (n >= 1 && n <= 6) add(ym, { kind: "var", desc: "Notebook", amount: 45000, method: CARD_B, inst: `${n}/6`, group: "dg-note", day: 8, cat: "Compras online", paid: paidOut });
      // compras no cartão (só o que já aconteceu)
      [[3, "Mercado", 32450, CARD_A, "Mercado", 0.5], [6, "Farmácia", 6890, CARD_A, "Saúde", 0], [11, "Restaurante", 15800, CARD_A, "Delivery e restaurantes", 0.5],
       [14, "Uber", 2340, CARD_B, "Transporte", 0], [19, "Presente de aniversário", 12000, CARD_B, "Presentes", 0], [22, "Cinema", 7600, CARD_A, "Lazer", 0.5]]
        .forEach(([d, desc, amount, method, cat, part]) => { if (past(ym, d)) add(ym, { kind: "var", desc, amount, method, cat, day: d, renan: Math.floor(amount * part), paid: paidOut, renanPaid: old && part > 0 }); });
      // débito e PIX
      [[2, "Padaria", 1850, "Mercado", 0], [5, "Mercado", 18990, "Mercado", 0.5], [9, "Uber", 2780, "Transporte", 0], [12, "iFood", 5490, "Delivery e restaurantes", 0],
       [15, "Farmácia", 4320, "Saúde", 0], [18, "Feira", 6400, "Mercado", 0.5], [21, "Pizza", 8900, "Delivery e restaurantes", 1], [25, "Academia", 9990, "Saúde", 0], [27, "Pet shop", 7350, "Pets", 0]]
        .forEach(([d, desc, amount, cat, part]) => { if (past(ym, d)) add(ym, { kind: "var", desc, amount, method: DEB, cat, day: d, renan: Math.round(amount * part), paid: true, renanPaid: old && part > 0 }); });
    }
    const resDate = new Date(t0); resDate.setDate(resDate.getDate() - 30);
    const settings = {
      profile: { name: "Visitante", payday: { type: "lastBiz" }, partner: "Alex", debit: DEB, cards: [
        { id: "laranja", name: "Laranja", method: CARD_A, closing: 25, due: 1, color: "#ec7000", tag: "la" },
        { id: "azul", name: "Azul", method: CARD_B, closing: 25, due: 5, color: "#0a7cff", tag: "az" }] },
      reserveName: "Reserva", reserveStart: { amount: 1250000, date: `${resDate.getFullYear()}-${pad(resDate.getMonth() + 1)}-${pad(resDate.getDate())}`, at: 0 },
      savePlans: { [shift(cur, lastBiz(cur) <= t0 ? 1 : 0)]: 50000 },
      catAuto: 1,
    };
    return { months, settings };
  }

  // guarda tudo só na memória; a interface é a mesma do cofre de verdade
  function store(hooks) {
    const d = data(); let months = d.months, settings = d.settings;
    const noop = async () => {};
    return {
      kind: "demo", demo: true,
      async start() { hooks.onSettings({ ...settings }); hooks.onData({ ...months }); hooks.onStatus("demo"); },
      putMonth(ym, items) { if (items.length) months[ym] = items; else delete months[ym]; hooks.onData({ ...months }); return Promise.resolve(); },
      putSettings(v) { settings = v || {}; hooks.onSettings({ ...settings }); return Promise.resolve(); },
      async importAll() { throw new Error("demo"); },
      exportAll() { return { app: "livro-caixa", version: 1, demo: true, months: { ...months }, settings: { ...settings } }; },
      sync: noop, pendingCount: () => 0,
      secret: () => "", newLinkKey: () => "", validLinkKey: () => false, linkPut: noop, linkGet: async () => ({}),
      vaultTag: () => "DEMO", linkUrl: () => location.origin + location.pathname,
      changePin: noop, account: () => null, normName: (s) => String(s || "").trim().toLowerCase(), setAccount: async () => "error",
      lockNow: noop, disconnect() { leave(); },
    };
  }
  function leave() { location.href = location.pathname; }
  const wanted = () => /[?&]demo\b/.test(location.search) || /^#demo$/.test(location.hash);
  window.LCDemo = { data, store, leave, wanted };
})();
