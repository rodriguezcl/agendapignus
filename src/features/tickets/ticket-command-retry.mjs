// A retry must keep the original version and command identifier: the server
// may have saved the first attempt even when its response did not arrive.
export async function prepareTicketCommand(previous, intent, preparePayload, createId) {
  const fingerprint = JSON.stringify(intent)
  if (previous?.fingerprint === fingerprint) return previous
  const payload = await preparePayload()
  return { fingerprint, payload, id: createId() }
}

export async function saveTicketAssignment(payload, post) {
  async function send() {
    const result = await post(payload)
    if (result?.ticket?.id !== payload.id) {
      throw Object.assign(new Error('Falta la confirmación de la asignación.'), { code: 'TICKET_ASSIGNMENT_UNCONFIRMED' })
    }
    return result
  }

  const canRetry = error => error.status >= 500 || error.status === 408 ||
    error.code === 'REQUEST_TIMEOUT' || error.code === 'TICKET_ASSIGNMENT_UNCONFIRMED' || error.name === 'TypeError'
  try {
    return await send()
  } catch (error) {
    if (!canRetry(error)) throw error
  }

  try {
    return await send()
  } catch (error) {
    if (!canRetry(error)) throw error
    throw new Error('No pudimos confirmar la asignación. Volvé a presionar Guardar gestión para verificarla o completar el guardado.', { cause: error })
  }
}
