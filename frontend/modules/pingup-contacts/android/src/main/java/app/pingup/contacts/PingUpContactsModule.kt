package app.pingup.contacts

import android.accounts.Account
import android.accounts.AccountManager
import android.content.ContentProviderOperation
import android.content.ContentResolver
import android.content.Context
import android.os.Build
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Im
import android.provider.ContactsContract.CommonDataKinds.Note
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.CommonDataKinds.StructuredName
import android.provider.ContactsContract.RawContacts
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class NewContactRecord : Record {
  @Field var givenName: String = ""
  @Field var familyName: String = ""
  @Field var phone: String = ""
  /** null = this phone only (no sync account) */
  @Field var accountType: String? = null
  @Field var accountName: String? = null
  /** optional free-text note (Contacts app "Notes") */
  @Field var note: String? = null
  /** optional PingUp username, saved as an IM address "PingUp: name" */
  @Field var username: String? = null
}

/**
 * PingUp's own "New contact", saving where the phone's Contacts app would:
 *  - getAccounts(): the accounts the Contacts app offers under "Save to" — every account whose contacts
 *    sync adapter can take new contacts (Google, Samsung, Xiaomi, Exchange, …), the SIM cards, with the
 *    names Android shows for them — plus which one the phone saves new contacts to by default.
 *  - addContact(): saves into the chosen account.
 * Needs only READ_CONTACTS / WRITE_CONTACTS (declared by expo-contacts).
 */
class PingUpContactsModule : Module() {
  private val context: Context get() = appContext.reactContext ?: throw CodedException("ERR_NO_CONTEXT", "Contacts aren't available right now", null)
  private val resolver: ContentResolver get() = context.contentResolver

  override fun definition() = ModuleDefinition {
    Name("PingUpContacts")

    AsyncFunction("getAccounts") {
      val ctx = context
      val labels = authenticatorLabels(ctx)
      // account types whose contacts adapter accepts new contacts (what the Contacts app lists)
      val writable = ContentResolver.getSyncAdapterTypes()
        .filter { it.authority == ContactsContract.AUTHORITY && it.supportsUploading() && it.accountType != ctx.packageName }
        .map { it.accountType }
        .toSet()
      val out = LinkedHashMap<String, Map<String, Any?>>()
      fun add(type: String, name: String, kind: String, label: String?) {
        if (type.isBlank() || name.isBlank()) return
        out.putIfAbsent("$type|$name", mapOf("type" to type, "name" to name, "kind" to kind, "label" to label))
      }
      val am = AccountManager.get(ctx)
      for (type in writable) {
        runCatching { am.getAccountsByType(type) }.getOrNull()?.forEach { add(it.type, it.name, "cloud", labels[it.type]) }
      }
      // accounts Android hides from AccountManager but that already hold contacts
      runCatching {
        resolver.query(RawContacts.CONTENT_URI, arrayOf(RawContacts.ACCOUNT_TYPE, RawContacts.ACCOUNT_NAME), "${RawContacts.DELETED}=0", null, null)?.use { c ->
          while (c.moveToNext()) {
            val t = c.getString(0) ?: continue
            val n = c.getString(1) ?: continue
            if (t in writable) add(t, n, "cloud", labels[t])
          }
        }
      }
      // SIM cards (Android 11+)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        runCatching {
          ContactsContract.SimContacts.getSimAccounts(resolver).forEach { sim ->
            add(sim.accountType, sim.accountName, "sim", "SIM ${sim.simSlotIndex + 1}")
          }
        }
      }
      mapOf("accounts" to out.values.toList(), "default" to defaultAccount(writable))
    }

    AsyncFunction("addContact") { c: NewContactRecord ->
      val phone = c.phone.trim()
      if (phone.isEmpty() || phone.length > 32) throw CodedException("ERR_PHONE", "Enter a phone number", null)
      if (c.givenName.length > 100 || c.familyName.length > 100) throw CodedException("ERR_NAME", "Name is too long", null)
      val note = c.note?.trim()?.takeIf { it.isNotEmpty() }
      val username = c.username?.trim()?.removePrefix("@")?.takeIf { it.isNotEmpty() }
      if ((note?.length ?: 0) > 1000 || (username?.length ?: 0) > 40) throw CodedException("ERR_FIELD", "Note or username is too long", null)
      val ops = ArrayList<ContentProviderOperation>()
      ops.add(
        ContentProviderOperation.newInsert(RawContacts.CONTENT_URI)
          .withValue(RawContacts.ACCOUNT_TYPE, c.accountType?.takeIf { it.isNotBlank() })
          .withValue(RawContacts.ACCOUNT_NAME, c.accountName?.takeIf { it.isNotBlank() })
          .build()
      )
      ops.add(
        ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
          .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
          .withValue(ContactsContract.Data.MIMETYPE, StructuredName.CONTENT_ITEM_TYPE)
          .withValue(StructuredName.GIVEN_NAME, c.givenName.trim())
          .withValue(StructuredName.FAMILY_NAME, c.familyName.trim().ifEmpty { null })
          .build()
      )
      ops.add(
        ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
          .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
          .withValue(ContactsContract.Data.MIMETYPE, Phone.CONTENT_ITEM_TYPE)
          .withValue(Phone.NUMBER, phone)
          .withValue(Phone.TYPE, Phone.TYPE_MOBILE)
          .build()
      )
      if (username != null) {
        ops.add(
          ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
            .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
            .withValue(ContactsContract.Data.MIMETYPE, Im.CONTENT_ITEM_TYPE)
            .withValue(Im.DATA, username)
            .withValue(Im.TYPE, Im.TYPE_OTHER)
            .withValue(Im.PROTOCOL, Im.PROTOCOL_CUSTOM)
            .withValue(Im.CUSTOM_PROTOCOL, "PingUp")
            .build()
        )
      }
      if (note != null) {
        ops.add(
          ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
            .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
            .withValue(ContactsContract.Data.MIMETYPE, Note.CONTENT_ITEM_TYPE)
            .withValue(Note.NOTE, note)
            .build()
        )
      }
      val res = resolver.applyBatch(ContactsContract.AUTHORITY, ops)
      res.firstOrNull()?.uri?.lastPathSegment ?: throw CodedException("ERR_SAVE", "Couldn't save the contact", null)
    }
  }

  /** "Google", "Samsung account", … — the names Android's account settings show. */
  private fun authenticatorLabels(ctx: Context): Map<String, String> {
    val pm = ctx.packageManager
    return runCatching {
      AccountManager.get(ctx).authenticatorTypes.mapNotNull { d ->
        runCatching { d.type to pm.getResourcesForApplication(d.packageName).getString(d.labelId) }.getOrNull()
      }.toMap()
    }.getOrDefault(emptyMap())
  }

  /**
   * Where the phone saves new contacts: { state: cloud | sim | local | unknown, type?, name? }.
   * Android 16 reports it directly; Android 14–15 give the default account; older phones don't say.
   * Read by reflection so any compile SDK works.
   */
  private fun defaultAccount(writable: Set<String>): Map<String, Any?> {
    if (Build.VERSION.SDK_INT >= 36) {
      runCatching {
        val cls = Class.forName("android.provider.ContactsContract\$RawContacts\$DefaultAccount")
        val res = cls.getMethod("getDefaultAccountForNewContacts", ContentResolver::class.java).invoke(null, resolver) ?: return@runCatching null
        val state = res.javaClass.getMethod("getState").invoke(res) as Int
        val account = res.javaClass.getMethod("getAccount").invoke(res) as Account?
        // DefaultAccountAndState: 1 not set, 2 local, 3 cloud, 4 SIM
        when (state) {
          3 -> account?.let { mapOf("state" to "cloud", "type" to it.type, "name" to it.name) }
          4 -> account?.let { mapOf("state" to "sim", "type" to it.type, "name" to it.name) }
          2 -> mapOf("state" to "local")
          else -> null
        }
      }.getOrNull()?.let { return it }
    }
    if (Build.VERSION.SDK_INT >= 34) {
      runCatching {
        val m = ContactsContract.Settings::class.java.getMethod("getDefaultAccount", ContentResolver::class.java)
        (m.invoke(null, resolver) as Account?)?.let { mapOf("state" to "cloud", "type" to it.type, "name" to it.name) }
      }.getOrNull()?.let { return it }
    }
    // older Android doesn't say: use where the newest contact saved by a person went (Contacts app default)
    runCatching {
      resolver.query(RawContacts.CONTENT_URI, arrayOf(RawContacts.ACCOUNT_TYPE, RawContacts.ACCOUNT_NAME), "${RawContacts.DELETED}=0", null, "${RawContacts._ID} DESC")?.use { c ->
        var seen = 0
        while (c.moveToNext() && seen < 200) {
          seen++
          val t = c.getString(0)
          val n = c.getString(1)
          if (t == null) return mapOf("state" to "local", "guess" to true)
          if (t in writable && n != null) return mapOf("state" to "cloud", "type" to t, "name" to n, "guess" to true)
        }
      }
    }
    return mapOf("state" to "unknown")
  }
}
