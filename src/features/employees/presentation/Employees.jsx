import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import { useActionPermissions } from '../../../presentation/hooks/useActionPermissions.mjs'
import { canDelegateRole, canManageEmployeeAccount } from '../../../domain/access/role-delegation.mjs'
import React from 'react'
import { sortEmployeesAlphabetically } from "../../../domain/shared/catalog-order.mjs";
import { useState, useRef } from "react";
import { roleCode } from "../../../domain/access/permissions.mjs";
import ModuleIntroduction from "../../../components/ModuleIntroduction.jsx";
import Icon from "../../../components/ui/Icon.jsx";
import EditorModal from "../../../components/ui/EditorModal.jsx";
import RequiredLabel from "../../../presentation/components/forms/RequiredLabel.jsx";
import { initials, currentLocalDate } from '../../../presentation/formatting.mjs'
import guardEligibility from '../../../../api/_lib/guard-eligibility.cjs'
import budgetEligibility from '../../../../api/_lib/budget-eligibility.cjs'
import salesAgentEligibility from '../../../../api/_lib/employee-sales-agent.cjs'

export default function Employees({ employees, setEmployees, roles, setNotice, ask, history, teams, weekly, persistEmployee, employeeBaseline, canEnableTechnical = false }) {
  const { can, granular, user } = useActionPermissions()
  const canEdit = ['employees.edit', 'employees.role', 'employees.password', 'employees.technical'].some(key => can(key, key !== 'employees.technical' || canEnableTechnical))
  const assignableRoles = React.useMemo(() => roles.filter(role => canDelegateRole(user, role)), [roles, user])
  const manageable = employee => canManageEmployeeAccount(user, employee, roles)
  employees = React.useMemo(() => sortEmployeesAlphabetically(employees), [employees])
  const [form, setForm] = useState(blankEmployee); const [editing, setEditing] = useState(null); const [open, setOpen] = useState(false)
  const [baseline, setBaseline] = useState(null)
  const [saving, setSaving] = useState(false)
  const saveGuard = useRef(false)
  const save = event => {
    event.preventDefault()
    if (saveGuard.current || (editing ? !canEdit : !can('employees.create'))) return
    const assignedRole = roles.find(role => String(role.id) === String(form.roleId))
    if (granular && (!editing || String(form.roleId) !== String(baseline?.roleId)) && !canDelegateRole(user, assignedRole)) { setNotice('No podés asignar ese rol.'); return }
    if (!assignedRole) { setNotice('Seleccioná un rol válido.'); return }
    const record = { ...form, firstName: form.firstName.trim(), lastName: form.lastName.trim(), name: `${form.firstName.trim()} ${form.lastName.trim()}`, roleId: assignedRole.id, role: assignedRole.name, id: editing || crypto.randomUUID(), technicalEnabled: !granular && ['operator', 'supervisor'].includes(roleCode(assignedRole)) ? false : form.technicalEnabled === true }
    if (budgetEligibility.canConfigureBudgetManagers(user) && (!editing || can('employees.edit')) && typeof record.canManageBudgets !== 'boolean') {
      record.canManageBudgets = Boolean(editing && budgetEligibility.canManageBudgets(baseline || form, employees, roles))
    }
    if (granular && editing && baseline) {
      for (const [permission, fields] of [
        ['employees.edit', ['firstName', 'lastName', 'name', 'phone', 'email', 'canReceiveCash', 'canBeSalesAgent', 'employmentStartDate']],
        ['employees.role', ['roleId', 'role']],
        ['employees.technical', ['technicalEnabled']]
      ]) if (!can(permission)) for (const key of fields) {
        if (Object.hasOwn(baseline, key)) record[key] = baseline[key]
        else delete record[key]
      }
      if (!can('employees.password')) delete record.password
    }
    ask(editing ? 'Confirmar edición' : 'Confirmar alta', `¿Querés guardar el perfil de ${record.name}?`, async () => {
      if (saveGuard.current || (editing ? !canEdit : !can('employees.create'))) return
      saveGuard.current = true
      setSaving(true)
      try {
        await persistEmployee(baseline, record)
        setOpen(false); setEditing(null); setForm(blankEmployee); setBaseline(null)
        setNotice('El colaborador fue guardado correctamente.')
      } finally { saveGuard.current = false; setSaving(false) }
    })
  }
  const changeStatus = async (employee, status) => {
    if (saveGuard.current || !can('employees.status') || !manageable(employee)) return
    saveGuard.current = true
    setSaving(true)
    try {
      const before = employeeBaseline(employee.id)
      await persistEmployee(before, { ...before, status })
      setNotice(status === 'Inactivo' ? 'Colaborador inactivo: acceso bloqueado y asignaciones pendientes retiradas. Revisá los servicios que quedaron sin técnico.' : 'Colaborador activado. Las asignaciones deben configurarse nuevamente.')
    } catch (error) { setNotice('No se pudo cambiar el estado. ' + (error.message || 'Intentá nuevamente.')) }
    finally { saveGuard.current = false; setSaving(false) }
  }
  const removeEmployee = async employee => {
    if (!can('employees.delete') || !manageable(employee)) return
    const agendaTeams = [...(teams || []), ...Object.entries(weekly || {}).flatMap(([key, value]) => key === '_monthlyTeams' ? Object.values(value || {}).flatMap(config => config?.teams || []) : key.startsWith('_') ? [] : value?.teams || [])]
    const referenced = history.some(record => (record.technicianIds || []).some(id => String(id) === String(employee.id))) || agendaTeams.some(team => (team.memberIds || []).some(id => String(id) === String(employee.id)))
    if (referenced && !can('employees.status')) { setNotice('El colaborador tiene asignaciones vinculadas. Necesitás permiso para desactivarlo.'); return }
    if (referenced) return changeStatus(employee, 'Inactivo')
    const before = employeeBaseline(employee.id)
    if (!before) throw new Error('Actualizá la lista de colaboradores antes de eliminar.')
    await persistEmployee(before, null)
    setNotice('El colaborador fue eliminado.')
  }
  return <><div className="module-intro"><ModuleIntroduction><p className="eyebrow">EQUIPO PIGNUS</p><h1>Colaboradores</h1><p>Administrá accesos, datos de contacto y disponibilidad del equipo.</p></ModuleIntroduction>{can('employees.create') && <button title="Abrí el formulario para registrar un colaborador y configurar su perfil." className="primary" disabled={granular && !assignableRoles.length} onClick={() => { const initialRole = assignableRoles[0]; const initialForm = newEmployeeForm(); setForm(granular && initialRole ? { ...initialForm, roleId: initialRole.id, role: initialRole.name } : initialForm); setBaseline(null); setEditing(null); setOpen(true) }}><Icon name="plus" />Nuevo colaborador</button>}</div>{open && <EmployeeForm {...{ form, setForm, roles, assignableRoles, save, cancel: () => setOpen(false), editing, canEnableTechnical, saving, budgetChecked: budgetEligibility.canManageBudgets(form, employees, roles) }} />}<div className="data-card employees-table"><div className="table-head">{['Colaborador', 'Rol', 'Correo', 'Contacto', 'Estado', 'Acciones'].map(x => <span key={x}>{x}</span>)}</div>{employees.map(x => <div className="employee-row" key={x.id}><div className="person"><span>{initials(x.name)}</span><b>{x.name}</b></div><div><em className="role-chip">{roles.find(role => String(role.id) === String(x.roleId))?.name || x.role}</em>{x.technicalEnabled === true && <small>También realiza servicios técnicos</small>}</div><div>{x.email}</div><div>{x.phone || 'Sin teléfono'}</div><div><button title={x.status === 'Activo' ? 'Marcá al colaborador como inactivo para dejar de usar su perfil activo.' : 'Marcá al colaborador como activo para habilitar su perfil.'} disabled={saving || !can('employees.status') || !manageable(x)} className={`status ${x.status === 'Activo' ? 'on' : ''}`} onClick={() => ask('Cambiar estado', `¿Querés marcar a ${x.name} como ${x.status === 'Activo' ? 'inactivo' : 'activo'}?`, () => changeStatus(x, x.status === 'Activo' ? 'Inactivo' : 'Activo'))}>{x.status}</button></div><div className="row-actions">{canEdit && manageable(x) && <button title="Modificá los datos, el rol y la configuración del colaborador." onClick={() => { setForm({ ...x, password: ''}); setBaseline(employeeBaseline(x.id)); setEditing(x.id); setOpen(true) }}><Icon name="edit" size={16} /></button>}{can('employees.delete') && manageable(x) && <button className="delete" title="Solicitá eliminar el perfil de este colaborador." onClick={() => ask('Eliminar colaborador', `¿Querés eliminar el perfil de ${x.name}?`, () => removeEmployee(x), true)}><Icon name="trash" size={16} /></button>}</div></div>)}</div></>
}

function EmployeeForm({ form, setForm, roles, assignableRoles, save, cancel, editing, canEnableTechnical = false, saving = false, budgetChecked }) {
  const { can, granular, user } = useActionPermissions()
  const canEditContact = !editing || can('employees.edit')
  const canEditBudgets = canEditContact && budgetEligibility.canConfigureBudgetManagers(user)
  const availableRoles = React.useMemo(() => {
    const allowed = new Set(assignableRoles)
    return roles.filter(role => allowed.has(role) || String(role.id) === String(form.roleId))
  }, [roles, assignableRoles, form.roleId])
  const initialForm = useRef(JSON.stringify(form))
  const set = key => event => setForm({ ...form, [key]: event.target.value })
  const selectedRoleCode = roleCode(roles.find(role => String(role.id) === String(form.roleId)) || { name: form.role })
  const restrictedRole = !granular && ['operator', 'supervisor'].includes(selectedRoleCode)
  const guardDate = guardEligibility.isCalendarDate(form.employmentStartDate) ? guardEligibility.guardEligibleFrom(form) : ''
  return <EditorModal active title={editing ? "Editar colaborador" : "Nuevo colaborador"} eyebrow={editing ? 'EDITAR REGISTRO' : 'ALTA DE COLABORADOR'} onClose={cancel} busy={saving} dirty={JSON.stringify(form) !== initialForm.current}>
    {({ requestClose }) => <form className="employee-form employee-form-wide" data-draft-scope="employee" onSubmit={save} aria-busy={saving}>
      <label><RequiredLabel>Nombre</RequiredLabel><input required autoComplete="given-name" disabled={!canEditContact} value={form.firstName || ''} onChange={set('firstName')} /></label>
      <label><RequiredLabel>Apellido</RequiredLabel><input required autoComplete="family-name" disabled={!canEditContact} value={form.lastName || ''} onChange={set('lastName')} /></label>
      <label>Teléfono<input type="tel" autoComplete="tel" disabled={!canEditContact} value={form.phone || ''} onChange={set('phone')} /></label>
      <label><RequiredLabel>Correo electrónico</RequiredLabel><input required type="email" autoComplete="email" disabled={!canEditContact} value={form.email || ''} onChange={set('email')} /></label>
      <label><RequiredLabel>Rol</RequiredLabel><AlphabeticalSelect disabled={Boolean(editing) && !can('employees.role')} required value={form.roleId ?? roles.find(role => role.name === form.role)?.id ?? ''} onChange={event => { const selectedRole = roles.find(role => String(role.id) === event.target.value); setForm({ ...form, roleId: selectedRole?.id, role: selectedRole?.name || '' }) }}>{availableRoles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</AlphabeticalSelect></label>
      <label>{editing ? 'Contraseña' : <RequiredLabel>Contraseña</RequiredLabel>}<input disabled={Boolean(editing) && !can('employees.password')} required={!editing} minLength="8" pattern="(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9]).{8,}" title="Usá al menos 8 caracteres, una mayúscula, una minúscula y un número." autoComplete="new-password" type="password" value={form.password || ''} placeholder={editing ? 'Dejar vacío para conservarla' : '8 caracteres, mayúscula, minúscula y número'} onChange={set('password')} /></label>
      <label>{editing ? 'Fecha de ingreso' : <RequiredLabel>Fecha de ingreso</RequiredLabel>}<input type="date" required={!editing} disabled={!canEditContact || saving} value={form.employmentStartDate || ''} aria-describedby={selectedRoleCode === 'technician' ? 'employee-guard-eligibility' : undefined} onChange={set('employmentStartDate')} />{selectedRoleCode === 'technician' && <small id="employee-guard-eligibility">{guardDate ? `Guardias habilitadas desde el ${guardDate.split('-').reverse().join('/')} (60 días desde el ingreso).` : editing ? 'Sin fecha de ingreso registrada: se conserva su habilitación actual de guardias.' : 'Las guardias se habilitan a los 60 días del ingreso.'}</small>}</label>
      <div className="employee-technical-option">
        <label className="employee-technical-toggle">
          <input type="checkbox" checked={!restrictedRole && form.technicalEnabled === true} disabled={saving || !can('employees.technical', canEnableTechnical) || restrictedRole} aria-describedby="employee-technical-help" onChange={event => setForm({ ...form, technicalEnabled: event.target.checked })} />
          <span>Puede realizar servicios técnicos</span>
        </label>
        <p id="employee-technical-help">{restrictedRole ? 'Este rol es de solo lectura y no admite servicios técnicos.' : granular ? 'Su rol también debe permitir realizar servicios técnicos.' : 'Conserva su rol y agrega el acceso a Mis servicios. Solo Administración puede cambiar esta habilitación.'}</p>
      </div>
      <div className="employee-technical-option"><label className="employee-technical-toggle"><input aria-describedby="employee-cash-help" type="checkbox" checked={form.canReceiveCash === true} disabled={saving || !can('employees.edit')} onChange={event => setForm({ ...form, canReceiveCash: event.target.checked })} /><span>Puede recibir pagos en efectivo</span></label><p id="employee-cash-help">Si está activo y habilitado, aparecerá en el desplegable de Cobranzas.</p></div>
      <div className="employee-technical-option">
        <label className="employee-technical-toggle">
          <input type="checkbox" checked={form.canBeSalesAgent === true} disabled={saving || !canEditContact || !salesAgentEligibility.canConfigureSalesAgents(user)}
            aria-describedby="employee-sales-agent-help" onChange={event => setForm({ ...form, canBeSalesAgent: event.target.checked })} />
          <span>Puede figurar como agente de ventas</span>
        </label>
        <p id="employee-sales-agent-help">Si está activo, se podrá elegir su nombre al registrar quién cerró la venta.</p>
      </div>
      <div className="employee-technical-option">
        <label className="employee-technical-toggle">
          <input type="checkbox" checked={budgetChecked} disabled={saving || !canEditBudgets} aria-describedby="employee-budget-help"
            onChange={event => setForm({ ...form, canManageBudgets: event.target.checked })} />
          <span>Puede gestionar presupuestos</span>
        </label>
        <p id="employee-budget-help">Los colaboradores activos y habilitados aparecen como responsables en Presupuestos. Solo Administración puede cambiar esta opción.</p>
      </div>
      <div className="employee-form-actions">
        <button title="Guardá los datos y la configuración del colaborador." className="primary" disabled={saving}><Icon name="check" />{saving ? 'Guardando…' : editing ? 'Guardar cambios' : 'Guardar colaborador'}</button>
        <button title="Cancelá esta operación sin aplicar los cambios del formulario." type="button" className="secondary" disabled={saving} onClick={requestClose}><Icon name="close" size={16} />Cancelar</button>
      </div>
    </form>}
  </EditorModal>
}

const blankEmployee = { firstName: '', lastName: '', name: '', roleId: 3, role: 'Técnico', phone: '', email: '', password: '', status: 'Activo' }
const newEmployeeForm = () => ({ ...blankEmployee, employmentStartDate: currentLocalDate() })
