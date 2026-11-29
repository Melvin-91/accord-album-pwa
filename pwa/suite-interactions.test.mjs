import test from "node:test";
import assert from "node:assert/strict";
import {suiteFeedback,suiteSyncState,suiteConfirm,installSuiteUpdate} from "./suite-interactions.mjs";
const element=()=>({dataset:{},classList:{add(){},toggle(){}},attributes:{},setAttribute(k,v){this.attributes[k]=v}});
test("shared feedback states and accessibility",()=>{const e=element();suiteFeedback(e,"Errore","error");assert.equal(e.attributes.role,"alert");assert.equal(e.dataset.feedbackState,"error");suiteFeedback(e,"Salvato","success");assert.equal(e.attributes.role,"status");assert.equal(e.hidden,false);suiteFeedback(e,"");assert.equal(e.hidden,true)});
test("shared sync state never conflates pending and completed",()=>{const e=element();suiteSyncState(e,"pending");assert.equal(e.textContent,"Da sincronizzare");suiteSyncState(e,"ready");assert.equal(e.textContent,"Sincronizzato");suiteSyncState(e,"offline");assert.equal(e.textContent,"Offline");assert.equal(e.attributes.role,"status")});
test("update and confirmation exported",()=>{assert.equal(typeof installSuiteUpdate,"function");assert.equal(typeof suiteConfirm,"function")});
test("monitor operation completion does not claim collection synchronization",()=>{const e=element();suiteSyncState(e,"operation");assert.equal(e.textContent,"Operazione in corso…");suiteSyncState(e,"done");assert.equal(e.textContent,"Operazione completata")});
