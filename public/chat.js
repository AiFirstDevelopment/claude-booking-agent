// The chat box: sends what the member types to the studio's server and shows the answer. The browser's cookie names
// the chat, so the server knows which agent answers; nothing here holds a key.
const list = document.getElementById('messages')
const form = document.getElementById('send')
const input = document.getElementById('message')

/** Adds one message, as text: **bold** becomes bold, and nothing else is read as markup. */
function show(from, text) {
  const item = document.createElement('li')
  item.className = `msg ${from}`
  text.split(/\*\*(.+?)\*\*/).forEach((part, i) => {
    item.append(i % 2 ? Object.assign(document.createElement('strong'), { textContent: part }) : part)
  })
  list.append(item)
  list.scrollTop = list.scrollHeight
  return item
}

// A reloaded page shows the chat so far.
fetch('/api/chat')
  .then((r) => r.json())
  .then(({ transcript }) => transcript.forEach((m) => show(m.from, m.text)))
  .catch(() => {})

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const message = input.value.trim()
  if (!message) return
  show('member', message)
  input.value = ''
  input.disabled = form.querySelector('button').disabled = true
  const typing = show('studio typing', 'Typing...')
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    })
    const { reply, error } = await response.json()
    typing.remove()
    show(reply ? 'studio' : 'error', reply ?? error)
  } catch {
    typing.remove()
    show('error', 'The studio could not be reached. Check your connection and try again.')
  }
  input.disabled = form.querySelector('button').disabled = false
  input.focus()
})
