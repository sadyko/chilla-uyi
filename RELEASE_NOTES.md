Fixes from the whole-app review.

- Cashier: a deposit taken without a patient can be cancelled («Отменить» in «Депозиты без пациента»). «Касса за месяц» shows these deposits.
- Reports: deposits no longer count as revenue. The «Отчёт владельца» chart matches its totals. In «Зарплата» an overpayment no longer lowers «Осталось».
- Visits and inpatient: discounts and the payer's share reach the patient's invoice correctly.
- Lab: «Сохранить всё» no longer reopens issued results.
- Stock: a count is refused if stock changed after its sheet was made; make a new sheet.
- Telegram bot: a shared phone number is confirmed. Debt broadcasts go only to patients with their own unpaid invoice.
- Settings: a re-import no longer blanks existing records. 9-digit phone numbers get +998.
- More screens in English and Uzbek.

Back on 1.3.0: a deposit cancelled in 1.3.1 shows again in «Депозиты без пациента». Do not attach it.
