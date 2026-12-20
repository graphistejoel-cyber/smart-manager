# Contrat webhook paiement — SMART MANAGER v0.8

## État et limites

La v0.8 ajoute une couche générique de réception de notifications de paiement signées. Elle ne constitue pas une intégration officielle Visa, Mastercard, PayPal, Apple Pay, Moov Money, TMoney, Flooz, Airtel/Tigo, Wave ou Western Union. Chaque prestataire exige un adaptateur de traduction et une configuration validés avec sa documentation officielle et un compte marchand de test.

## Endpoint

`POST /api/webhooks/payments/:provider`

Prestataires acceptés par le registre : `VISA`, `MASTERCARD`, `PAYPAL`, `APPLE_PAY`, `MOOV_MONEY`, `T_MONEY`, `FLOOZ`, `AIRTEL_TIGO`, `WAVE`, `WESTERN_UNION`.

En-tête obligatoire : `X-SM-Signature: sha256=<hex HMAC-SHA256>` calculé sur les octets exacts du corps HTTP avec le secret propre au prestataire.

Variables serveur : `PAYMENT_WEBHOOK_SECRET_<PROVIDER>` et `PAYMENT_BENEFICIARY_<PROVIDER>`. Les valeurs restent côté serveur.

## Corps canonique attendu

```json
{
  "event_id": "identifiant-unique-fourni-par-le-prestataire",
  "event_type": "payment.succeeded",
  "merchant_reference": "SM-reference-interne-retournee-a-la-creation-de-commande",
  "transaction_reference": "reference-transaction-prestataire",
  "amount": 12500,
  "currency": "XOF",
  "beneficiary": "identifiant-marchand-attendu"
}
```

Types acceptés : `payment.succeeded`, `payment.failed`, `payment.refunded`. Montant entier en unité mineure / unité monétaire attendue par le système et devise ISO à trois lettres. Le marchand doit confirmer l'unité utilisée par son prestataire avant activation.

## Contrôles appliqués

- HMAC vérifié en temps constant sur le corps brut.
- Prestataire autorisé et secret/bénéficiaire configurés.
- Identifiant d'événement unique par prestataire.
- Correspondance de la référence marchande interne avec une tentative de paiement existante.
- Correspondance prestataire, montant, devise, commande et bénéficiaire.
- Protection contre le rejeu par contrainte unique en base.
- Événement et changement de statut traités dans une transaction PostgreSQL.
- Journal d'activité créé après validation.

Le webhook ne permet jamais de passer directement à `CASH_ACCEPTED`. La caisse doit toujours effectuer son contrôle.

## Flux boutique

`POST /api/shop/orders` crée la commande. Si `payment_method` correspond à un prestataire du registre, une tentative `PENDING` et une `merchant_reference` sont créées et retournées. Cela ne déclenche pas encore une page de paiement ni une transaction chez le prestataire : l'initiation / redirection doit être ajoutée dans un adaptateur officiel spécifique.

La clé `SHOP_API_KEY` ne doit jamais être placée dans le navigateur. L'appel boutique doit être effectué depuis un backend ou une fonction serveur.
