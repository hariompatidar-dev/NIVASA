const navToggle = document.querySelector(".nav-toggle");
const navContent = document.querySelector(".nav-content");

if (navToggle && navContent) {
  navToggle.addEventListener("click", () => {
    const isOpen = navContent.classList.toggle("is-open");
    navToggle.setAttribute("aria-expanded", String(isOpen));
    navToggle.innerHTML = isOpen
      ? '<i class="fa-solid fa-xmark"></i>'
      : '<i class="fa-solid fa-bars"></i>';
  });
}

document.querySelectorAll("form.needs-validation").forEach((form) => {
  form.addEventListener("submit", (event) => {
    if (!form.checkValidity()) {
      event.preventDefault();
      form.classList.add("was-validated");
    }
  });
});
