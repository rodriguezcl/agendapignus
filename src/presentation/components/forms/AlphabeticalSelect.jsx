import React, { Children, Fragment, forwardRef } from 'react'
import { sortOptionsAlphabetically } from '../../../domain/shared/catalog-order.mjs'

function optionElements(children) {
  return Children.toArray(children).flatMap(child => {
    if (child.type !== Fragment) return [child]
    return optionElements(child.props.children).map(option => (
      React.isValidElement(option) ? React.cloneElement(option, { key: `${child.key}/${option.key}` }) : option
    ))
  })
}

function optionLabel({ label, children, value }) {
  return label ?? (Children.toArray(children).join('') || value)
}

export default forwardRef(function AlphabeticalSelect({ children, ...props }, ref) {
  const placeholders = []
  const options = []
  for (const option of optionElements(children)) {
    if (option.type !== 'option') continue
    if (option.props.value === '') placeholders.push(option)
    else options.push({ element: option, label: optionLabel(option.props) })
  }
  const sorted = sortOptionsAlphabetically(options, option => option.label)
  return <select {...props} ref={ref}>{placeholders}{sorted.map(option => option.element)}</select>
})
