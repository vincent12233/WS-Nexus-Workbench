import test from 'node:test'
import assert from 'node:assert/strict'
import {createElement as h} from 'preact'
import {cloneElement,createElement,isValidElement,jsx} from './react.js'

const change=()=>{}

test('keeps native change events on the app\'s own text fields', () => {
  for(const type of ['input','textarea']) {
    const node=h(type,{onChange:change,class:'mine'})
    assert.equal(node.props.onChange,change)
    assert.equal(node.props.oninput??node.props.onInput,undefined)
    assert.ok(isValidElement(node))
  }
})

test('gives library text fields the React behaviour', () => {
  for(const node of [createElement('input',{onChange:change}),jsx('textarea',{onChange:change}),cloneElement(createElement('input',{}),{onChange:change})]) {
    assert.equal(node.props.onChange,undefined)
    assert.equal(node.props.oninput??node.props.onInput,change)
  }
  // A failed library render must not leave the rewrite switched on.
  assert.throws(()=>createElement('input',{get value(){throw new Error('render')}}))
  assert.equal(h('input',{onChange:change}).props.onChange,change)
})
