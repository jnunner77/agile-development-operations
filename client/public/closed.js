(function () {
  var KEY = 'closed-signed-in';
  var field = function (id) { return document.getElementById(id); };
  var say = function (text) { field('message').textContent = text; };
  // Signed in, yet this page again: not an administrator.
  if (sessionStorage.getItem(KEY)) {
    sessionStorage.removeItem(KEY);
    say("You're signed in, but only administrators can use this for now.");
  }
  // The password is expired or temporary: ask for a new one.
  var askForNew = function () {
    field('change').hidden = field('change').disabled = false;
    field('username').readOnly = field('password').readOnly = true;
    field('submit').textContent = 'Change password';
    field('new').focus();
    say('Choose a new password to continue.');
  };
  field('form').addEventListener('submit', function (event) {
    event.preventDefault();
    var changing = !field('change').disabled;
    var body = { username: field('username').value };
    if (changing) {
      if (field('new').value !== field('again').value) return say("The two passwords don't match.");
      body.currentPassword = field('password').value;
      body.newPassword = field('new').value;
    } else {
      body.password = field('password').value;
    }
    // One request at a time: sign-in attempts are limited.
    field('submit').disabled = true;
    say(changing ? 'Changing…' : 'Signing in…');
    var failed = function (text) {
      field('submit').disabled = false;
      say(text);
    };
    fetch(changing ? '/api/auth/password' : '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) return failed(data.error || 'Sign-in failed.');
          if (data.status === 'change') {
            field('submit').disabled = false;
            return askForNew();
          }
          sessionStorage.setItem(KEY, '1');
          location.reload();
        });
      })
      .catch(function () { failed('Sign-in failed. Try again.'); });
  });
})();
