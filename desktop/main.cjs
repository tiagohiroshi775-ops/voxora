'use strict';
const {app}=require('electron');
const {startDesktop}=require('./runtime.cjs');
// The packaged desktop always opens exactly the same deployed frontend as a browser.
startDesktop('https://voxora-zghs.onrender.com').catch(error=>{console.error(error);app.quit();});
app.on('window-all-closed',()=>app.quit());
