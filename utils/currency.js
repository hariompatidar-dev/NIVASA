const currencies = Object.freeze("INR JPY THB SGD IDR GBP EUR CHF USD CAD MXN AED SAR OMR ZAR KES MAD EGP AUD NZD BRL ARS CLP".split(" "));

const formats = new Map(currencies.map(currency => [
  currency,
  new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", {
    style: "currency", currency, currencyDisplay: currency === "INR" ? "symbol" : "code",
    // Some ICU releases use cash rounding for rupiah. Keep ISO minor units.
    ...(currency === "IDR" ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {}),
    ...(currency === "INR" ? { minimumFractionDigits: 0 } : {}),
  }),
]));

function formatPrice({ price, currency = "INR" }) {
  return formats.get(currency)?.format(price || 0) ?? "—";
}

module.exports = { currencies, formatPrice };
