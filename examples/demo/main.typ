// A short Typst document to try the plugin with: open it, then pick "Editor | PDF" in the view toggle.
#set page(paper: "a4", margin: 2.5cm)
#set text(size: 11pt)
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")

#align(center)[
  #text(size: 18pt, weight: "bold")[Heat Flow on a Thin Rod] \
  #v(0.5em)
  A. Student
]

#v(1em)

We derive the heat equation for a thin rod, solve it with separation of variables, and compare
the series solution with a finite-difference scheme. @sec:series gives the exact series and
@tab:error compares the numerical error.

= The heat equation <sec:equation>

Let $u(x, t)$ be the temperature at position $x in [0, L]$ and time $t >= 0$. Conservation of
energy and Fourier's law give
$ (partial u)/(partial t) = alpha (partial^2 u)/(partial x^2), quad u(0, t) = u(L, t) = 0, $ <eq:heat>
where $alpha > 0$ is the thermal diffusivity @fourier1822 @carslaw1959.

= Separation of variables <sec:series>

Writing $u(x, t) = X(x) T(t)$ in @eq:heat splits it into two ordinary differential equations,
leaving the eigenmodes $X_n(x) = sin(n pi x / L)$. The solution is
$ u(x, t) = sum_(n=1)^oo b_n e^(-alpha (n pi / L)^2 t) sin((n pi x) / L), $ <eq:series>
where higher modes decay rapidly after a short time.

= A numerical check <sec:numerics>

The explicit scheme $u_i^(k+1) = u_i^k + r (u_(i+1)^k - 2 u_i^k + u_(i-1)^k)$ with
$r = alpha Delta t / Delta x^2$ is stable for $r <= 1/2$ @crank1947.

#figure(
  table(
    columns: (auto, auto, auto),
    stroke: (x, y) => if y == 0 { (bottom: 0.8pt) } else { none },
    [*Method*], [*Grid points*], [*Max. error*],
    [Series, 10 terms], [---], [$2.1 times 10^(-6)$],
    [Explicit, $r = 0.4$], [51], [$3.8 times 10^(-4)$],
    [Explicit, $r = 0.4$], [101], [$9.6 times 10^(-5)$],
  ),
  caption: [Largest error at $t = 0.1$ against the exact solution.],
) <tab:error>

Halving the grid spacing divides the error by about four, confirming second-order accuracy in
space (see @sec:series).

#bibliography("refs.bib")
