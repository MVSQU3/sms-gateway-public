# Références Android officielles (phase 0)

À relire et citer dans le rapport de faisabilité ; ne rien affirmer sur `SEND_SMS` sans les avoir consultées.

- Permission `SEND_SMS` (hard-restricted, dangereuse) : https://developer.android.com/reference/android/Manifest.permission#SEND_SMS
- `SmsManager` (sendTextMessage, sendMultipartTextMessage, PendingIntent sent/delivery) : https://developer.android.com/reference/android/telephony/SmsManager
- Changements de comportement Android 12 : https://developer.android.com/about/versions/12/behavior-changes-12 (et `behavior-changes-all` pour toutes les versions)

Points à confirmer expérimentalement sur le S10e (One UI 4.1) : comportement d'une installation par `adb install`, présence éventuelle d'un réglage « Autoriser les paramètres restreints », restrictions spécifiques Samsung.
