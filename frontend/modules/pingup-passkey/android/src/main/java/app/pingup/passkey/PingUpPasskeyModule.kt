package app.pingup.passkey

import android.os.Build
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** Passkeys through Android Credential Manager: JSON in (WebAuthn options from the server), JSON out. */
class PingUpPasskeyModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

  private fun fail(promise: Promise, e: Throwable) {
    val code = when (e) {
      is CreateCredentialCancellationException, is GetCredentialCancellationException -> "CANCELLED"
      is NoCredentialException -> "NO_CREDENTIAL"
      else -> "FAILED"
    }
    promise.reject(CodedException(code, e.message ?: code, null))
  }

  override fun definition() = ModuleDefinition {
    Name("PingUpPasskey")

    // Credential Manager passkeys need Android 9 or newer
    Function("isSupported") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.P }

    AsyncFunction("create") { requestJson: String, promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject(CodedException("NO_ACTIVITY", "PingUp isn’t open", null))
      scope.launch {
        try {
          val r = CredentialManager.create(activity).createCredential(activity, CreatePublicKeyCredentialRequest(requestJson))
          promise.resolve((r as CreatePublicKeyCredentialResponse).registrationResponseJson)
        } catch (e: Throwable) {
          fail(promise, e)
        }
      }
    }

    AsyncFunction("get") { requestJson: String, promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject(CodedException("NO_ACTIVITY", "PingUp isn’t open", null))
      scope.launch {
        try {
          val r = CredentialManager.create(activity).getCredential(activity, GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson))))
          val c = r.credential as? PublicKeyCredential ?: throw NoCredentialException("not a passkey")
          promise.resolve(c.authenticationResponseJson)
        } catch (e: Throwable) {
          fail(promise, e)
        }
      }
    }

    OnDestroy { scope.cancel() }
  }
}
