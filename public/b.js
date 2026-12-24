// Página pública de baja: sms.iglesiahillsong.com/b
const $ = (id) => document.getElementById(id);
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const button = form.querySelector('button');
  $('error').hidden = true;
  button.disabled = true;
  try {
    const res = await fetch('/api/baja', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: form.phone.value, comment: form.comment.value }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'No se ha podido enviar. Prueba otra vez.');
    form.hidden = true;
    $('intro').hidden = true;
    $('done').hidden = false;
  } catch (ex) {
    $('error').textContent = ex instanceof TypeError ? 'No hay conexión. Prueba otra vez.' : ex.message;
    $('error').hidden = false;
  }
  button.disabled = false;
});
