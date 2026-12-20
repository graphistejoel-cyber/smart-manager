#!/usr/bin/env node
'use strict';
// Génère un hash bcrypt (coût 12) pour créer le compte directeur par SQL sans jamais
// transmettre le mot de passe en clair. Le mot de passe est saisi dans le terminal
// (non affiché) ou via la variable HASH_PASSWORD ; il n'est jamais enregistré.
const bcrypt = require('bcryptjs');
const readline = require('node:readline');

function hashAndPrint(password) {
  if (!password || password.length < 12) {
    console.error('Mot de passe trop court (12 caractères minimum).');
    process.exit(1);
  }
  console.log(bcrypt.hashSync(password, 12));
}

if (process.env.HASH_PASSWORD) {
  hashAndPrint(process.env.HASH_PASSWORD);
} else {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  rl._writeToOutput = (text) => { if (text.includes('Mot de passe')) process.stderr.write(text); };
  rl.question('Mot de passe (12 caractères minimum, saisie masquée) : ', (answer) => {
    rl.close();
    process.stderr.write('\n');
    hashAndPrint(answer);
  });
}
