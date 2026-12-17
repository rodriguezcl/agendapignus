import zonesModel from '../../../../api/_lib/alarm-zones.cjs'

// Compare the same rows and fields that the account endpoint persists.
function normalized(rows) {
  return zonesModel.validateZones(rows, false).filter(zonesModel.zoneHasData)
}

export function sameAccountZones(left, right) {
  try {
    return JSON.stringify(normalized(left)) === JSON.stringify(normalized(right))
  } catch {
    // Invalid drafts must remain editable so the user can correct them.
    return false
  }
}

export async function saveAccountZones(target, profile, draft, { write, read }) {
  const zones = normalized(draft)
  const confirmed = result => typeof result?.profile?.version === 'string' &&
    result.profile.version !== profile.version && sameAccountZones(zones, result.profile.zones)
  try {
    const result = await write({ action: 'save', ...target, expectedVersion: profile.version, zones })
    if (confirmed(result)) return result
  } catch (error) {
    if (error.status && error.status < 500 && error.status !== 408) throw error
  }

  // A lost response can follow a committed write. Read back once, never replay the POST.
  const current = await read(target).catch(() => null)
  if (confirmed(current)) return current
  if (current?.profile && current.profile.version !== profile.version) {
    throw Object.assign(new Error('Las zonas cambiaron en otra sesión. Revisá la ficha antes de guardar.'), { status: 409 })
  }
  throw new Error('No se pudo confirmar el guardado. Conservamos tus cambios. Podés volver a tocar «Guardar zonas».')
}
